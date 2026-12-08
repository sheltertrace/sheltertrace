// SERVER ONLY. Volunteer shifts: clock in/out from the portal, a volunteer's
// own hours, and the staff verification queue. Called by /api/volunteer/* on
// the service-role key; every query error throws VolunteerAuthUnavailable,
// which the routes turn into a visible 503.
//
// Isolation: every volunteer query is filtered by the volunteer id from the
// session, never one from the request, and returns the VolunteerShift shape
// (no staff ids, no coordinates, nobody else's rows).
//
// Auto-close: there is no cron (Vercel Hobby cron limits once blocked every
// build). A shift left open longer than auto_close_shift_after_hours is closed
// at clock_in + that many hours, marked auto_closed, whenever it is next read
// or written by any of the functions below.
import type { SupabaseClient } from "@supabase/supabase-js";
import { canClockIn, checked, VolunteerAuthUnavailable, type VolunteerSafe } from "./volunteerAuth";
import {
  checkLocation, computeTotals, shiftFlags, shiftMinutes, toVolunteerShift,
  type ClockInLocation, type GeofenceSettings, type HoursTotals, type LocationCheck, type ShiftRow, type VolunteerShift,
} from "./volunteerHours";

const SHIFT_COLUMNS = "id, volunteer_id, platform_customer_id, clock_in, clock_out, source, verified, verified_at, rejected_at, auto_closed, auto_closed_at, location_check, clock_in_distance_m, clock_in_accuracy_m, review_note";

const PAGE = 1000; // PostgREST's default row cap; read in pages so all-time totals never silently stop at it.
export const RECENT_SHIFTS = 25;
export const MAX_REVIEW_BATCH = 200;

export interface VolunteerSettings extends GeofenceSettings { auto_close_shift_after_hours: number }

export async function getVolunteerSettings(db: SupabaseClient, customerId: string): Promise<VolunteerSettings> {
  const { data } = checked(await db.from("volunteer_settings")
    .select("geofence_lat, geofence_lng, geofence_radius_meters, auto_close_shift_after_hours")
    .eq("platform_customer_id", customerId).maybeSingle(), "volunteer settings");
  const s = (data ?? {}) as Record<string, unknown>;
  const num = (v: unknown, fallback: number | null) => (v == null || v === "" || !Number.isFinite(Number(v)) ? fallback : Number(v));
  return {
    geofence_lat: num(s.geofence_lat, null),
    geofence_lng: num(s.geofence_lng, null),
    geofence_radius_meters: num(s.geofence_radius_meters, 200) ?? 200,
    auto_close_shift_after_hours: num(s.auto_close_shift_after_hours, 8) ?? 8,
  };
}

/** Closes shifts open longer than the limit. Returns the ids it closed. */
export async function autoCloseStale(
  db: SupabaseClient, scope: { volunteer_id: string } | { platform_customer_id: string }, hours: number, now: Date,
): Promise<string[]> {
  const limitMs = hours * 3600_000;
  const cutoff = new Date(now.getTime() - limitMs).toISOString();
  let q = db.from("volunteer_shifts").select("id, clock_in").is("clock_out", null).lt("clock_in", cutoff);
  q = "volunteer_id" in scope ? q.eq("volunteer_id", scope.volunteer_id) : q.eq("platform_customer_id", scope.platform_customer_id);
  const { data } = checked(await q, "find stale shifts");
  const closed: string[] = [];
  for (const s of (data ?? []) as { id: string; clock_in: string }[]) {
    const clockOut = new Date(new Date(s.clock_in).getTime() + limitMs).toISOString();
    // `clock_out IS NULL` again: if the volunteer clocked out in the meantime, theirs stands.
    const { data: rows } = checked(await db.from("volunteer_shifts")
      .update({ clock_out: clockOut, auto_closed: true, auto_closed_at: now.toISOString() })
      .eq("id", s.id).is("clock_out", null).select("id"), "auto-close shift");
    if (((rows ?? []) as unknown[]).length) closed.push(s.id);
  }
  return closed;
}

async function allShiftsFor(db: SupabaseClient, volunteerId: string): Promise<ShiftRow[]> {
  const out: ShiftRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data } = checked(await db.from("volunteer_shifts").select(SHIFT_COLUMNS)
      .eq("volunteer_id", volunteerId).order("clock_in", { ascending: false }).range(from, from + PAGE - 1), "read shifts");
    const page = (data ?? []) as ShiftRow[];
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

async function openShiftFor(db: SupabaseClient, volunteerId: string): Promise<ShiftRow | null> {
  const { data } = checked(await db.from("volunteer_shifts").select(SHIFT_COLUMNS)
    .eq("volunteer_id", volunteerId).is("clock_out", null).order("clock_in", { ascending: false }).limit(1), "read open shift");
  return ((data ?? []) as ShiftRow[])[0] ?? null;
}

// ── Volunteer side ───────────────────────────────────────────────────────────

export interface MyHours {
  open: VolunteerShift | null;
  totals: HoursTotals;
  recent: VolunteerShift[];
  auto_close_hours: number;
  /** Shifts this request closed automatically, so the page can say so. */
  auto_closed_now: VolunteerShift[];
}

export async function myHours(db: SupabaseClient, v: VolunteerSafe, now: Date): Promise<MyHours> {
  const settings = await getVolunteerSettings(db, v.platform_customer_id);
  const closedIds = await autoCloseStale(db, { volunteer_id: v.id }, settings.auto_close_shift_after_hours, now);
  const rows = await allShiftsFor(db, v.id);
  const open = rows.find((r) => !r.clock_out) ?? null;
  return {
    open: open ? toVolunteerShift(open) : null,
    totals: computeTotals(rows, now),
    recent: rows.filter((r) => r.clock_out).slice(0, RECENT_SHIFTS).map(toVolunteerShift),
    auto_close_hours: settings.auto_close_shift_after_hours,
    auto_closed_now: rows.filter((r) => closedIds.includes(r.id)).map(toVolunteerShift),
  };
}

export type ClockInResult =
  | { ok: true; shift: VolunteerShift; already_open: boolean; location_check: LocationCheck | null; distance_m: number | null; radius_m: number; auto_closed_now: VolunteerShift[] }
  | { ok: false; error: "not_active" };

export async function clockIn(db: SupabaseClient, v: VolunteerSafe, loc: ClockInLocation, now: Date): Promise<ClockInResult> {
  if (!canClockIn(v.status)) return { ok: false, error: "not_active" };
  const settings = await getVolunteerSettings(db, v.platform_customer_id);
  const closedIds = await autoCloseStale(db, { volunteer_id: v.id }, settings.auto_close_shift_after_hours, now);
  const autoClosedNow = await shiftsByIds(db, v.id, closedIds);

  const existing = await openShiftFor(db, v.id);
  if (existing) {
    return { ok: true, shift: toVolunteerShift(existing), already_open: true, location_check: existing.location_check ?? null, distance_m: existing.clock_in_distance_m ?? null, radius_m: settings.geofence_radius_meters, auto_closed_now: autoClosedNow };
  }

  const where = checkLocation(settings, loc);
  const { data, error } = await db.from("volunteer_shifts").insert({
    volunteer_id: v.id,
    platform_customer_id: v.platform_customer_id,
    clock_in: now.toISOString(),
    source: "app",
    clock_in_lat: where.lat,
    clock_in_lng: where.lng,
    clock_in_accuracy_m: where.accuracy_m,
    clock_in_distance_m: where.distance_m,
    location_check: where.location_check,
  }).select(SHIFT_COLUMNS).single();

  if (error) {
    // The unique open-shift index: a second tap (or another phone) got there first. Show that shift.
    if ((error as { code?: string }).code === "23505") {
      const winner = await openShiftFor(db, v.id);
      if (winner) {
        return { ok: true, shift: toVolunteerShift(winner), already_open: true, location_check: winner.location_check ?? null, distance_m: winner.clock_in_distance_m ?? null, radius_m: settings.geofence_radius_meters, auto_closed_now: autoClosedNow };
      }
    }
    throw new VolunteerAuthUnavailable(`clock in: ${error.message}`);
  }
  return { ok: true, shift: toVolunteerShift(data as ShiftRow), already_open: false, location_check: where.location_check, distance_m: where.distance_m, radius_m: settings.geofence_radius_meters, auto_closed_now: autoClosedNow };
}

async function shiftsByIds(db: SupabaseClient, volunteerId: string, ids: string[]): Promise<VolunteerShift[]> {
  if (!ids.length) return [];
  const { data } = checked(await db.from("volunteer_shifts").select(SHIFT_COLUMNS)
    .eq("volunteer_id", volunteerId).in("id", ids), "read auto-closed shifts");
  return ((data ?? []) as ShiftRow[]).map(toVolunteerShift);
}

export type ClockOutResult =
  | { ok: true; shift: VolunteerShift; outcome: "clocked_out" | "already_closed" | "auto_closed" }
  | { ok: false; error: "not_found" };

export async function clockOut(db: SupabaseClient, v: VolunteerSafe, shiftId: string, now: Date): Promise<ClockOutResult> {
  const settings = await getVolunteerSettings(db, v.platform_customer_id);
  const closedIds = await autoCloseStale(db, { volunteer_id: v.id }, settings.auto_close_shift_after_hours, now);

  const { data: updated } = checked(await db.from("volunteer_shifts").update({ clock_out: now.toISOString() })
    .eq("id", shiftId).eq("volunteer_id", v.id).is("clock_out", null).select(SHIFT_COLUMNS), "clock out");
  const row = ((updated ?? []) as ShiftRow[])[0];
  if (row) return { ok: true, shift: toVolunteerShift(row), outcome: "clocked_out" };

  // Nothing closed: not theirs / no such shift, or it was already closed (a retried tap, or auto-close).
  const { data: existing } = checked(await db.from("volunteer_shifts").select(SHIFT_COLUMNS)
    .eq("id", shiftId).eq("volunteer_id", v.id).limit(1), "read shift");
  const shift = ((existing ?? []) as ShiftRow[])[0];
  if (!shift) return { ok: false, error: "not_found" };
  return { ok: true, shift: toVolunteerShift(shift), outcome: closedIds.includes(shift.id) || shift.auto_closed ? "auto_closed" : "already_closed" };
}

// ── Staff side ───────────────────────────────────────────────────────────────

export interface QueueItem {
  id: string;
  volunteer_id: string;
  volunteer_name: string;
  clock_in: string;
  clock_out: string;
  minutes: number;
  source: string;
  location_check: LocationCheck | null;
  distance_m: number | null;
  accuracy_m: number | null;
  auto_closed: boolean;
  flags: string[];
}

export const QUEUE_LIMIT = 500;

export async function verificationQueue(db: SupabaseClient, customerId: string, now: Date): Promise<{ items: QueueItem[]; truncated: boolean; open_now: number; radius_m: number; geofence_set: boolean; auto_close_hours: number }> {
  const settings = await getVolunteerSettings(db, customerId);
  await autoCloseStale(db, { platform_customer_id: customerId }, settings.auto_close_shift_after_hours, now);

  const { data } = checked(await db.from("volunteer_shifts").select(SHIFT_COLUMNS)
    .eq("platform_customer_id", customerId).eq("verified", false).is("rejected_at", null).not("clock_out", "is", null)
    .order("clock_in", { ascending: true }).limit(QUEUE_LIMIT + 1), "read unverified shifts");
  const rows = (data ?? []) as ShiftRow[];

  const { count: openNow } = checked(await db.from("volunteer_shifts").select("id", { count: "exact", head: true })
    .eq("platform_customer_id", customerId).is("clock_out", null), "count open shifts");

  const ids = [...new Set(rows.map((r) => r.volunteer_id))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: vols } = checked(await db.from("volunteers").select("id, first_name, last_name")
      .eq("platform_customer_id", customerId).in("id", ids), "read volunteer names");
    for (const v of (vols ?? []) as { id: string; first_name: string; last_name: string }[]) names.set(v.id, `${v.first_name} ${v.last_name}`.trim());
  }

  return {
    items: rows.slice(0, QUEUE_LIMIT).map((r) => ({
      id: r.id,
      volunteer_id: r.volunteer_id,
      volunteer_name: names.get(r.volunteer_id) ?? "(unknown volunteer)",
      clock_in: r.clock_in,
      clock_out: r.clock_out as string,
      minutes: shiftMinutes(r) ?? 0,
      source: r.source,
      location_check: r.location_check ?? null,
      distance_m: r.clock_in_distance_m ?? null,
      accuracy_m: r.clock_in_accuracy_m ?? null,
      auto_closed: !!r.auto_closed,
      flags: shiftFlags(r),
    })),
    truncated: rows.length > QUEUE_LIMIT,
    open_now: openNow ?? 0,
    radius_m: settings.geofence_radius_meters,
    geofence_set: settings.geofence_lat != null && settings.geofence_lng != null,
    auto_close_hours: settings.auto_close_shift_after_hours,
  };
}

export interface ReviewResult { reviewed: string[]; skipped: string[] }

/**
 * Verify or reject closed, unreviewed shifts of this customer. `staffId` is
 * the verified session's account id, never a value from the request body.
 * Shifts that are open, already reviewed, or another customer's are skipped
 * and reported, not changed.
 */
export async function reviewShifts(
  db: SupabaseClient, customerId: string, staffId: string, ids: string[], action: "verify" | "reject", note: string | null, now: Date,
): Promise<ReviewResult> {
  const stamp = now.toISOString();
  const patch = action === "verify"
    ? { verified: true, verified_by: staffId, verified_at: stamp, review_note: note }
    : { rejected_by: staffId, rejected_at: stamp, review_note: note };
  const { data } = checked(await db.from("volunteer_shifts").update(patch)
    .in("id", ids).eq("platform_customer_id", customerId).eq("verified", false).is("rejected_at", null).not("clock_out", "is", null)
    .select("id"), action === "verify" ? "verify shifts" : "reject shifts");
  const reviewed = ((data ?? []) as { id: string }[]).map((r) => r.id);
  return { reviewed, skipped: ids.filter((id) => !reviewed.includes(id)) };
}

export function isShiftId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id);
}

/** Validates the review request body. */
export function parseReviewRequest(body: unknown): { ids: string[]; action: "verify" | "reject"; note: string | null } | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.action !== "verify" && b.action !== "reject") return null;
  if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > MAX_REVIEW_BATCH) return null;
  if (!b.ids.every((id) => isShiftId(id))) return null;
  const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 500) : null;
  return { ids: [...new Set(b.ids as string[])], action: b.action, note };
}
