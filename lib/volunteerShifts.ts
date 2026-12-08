// SERVER ONLY. Volunteer shifts: clock in/out from the portal, a volunteer's
// own hours, and the staff hours list. Called by /api/volunteer/* on the
// service-role key; every query error throws VolunteerAuthUnavailable, which
// the routes turn into a visible 503.
//
// Hours count when logged; there is no review step. Staff correct exceptions:
// edit times, add a note, delete a shift. Those changes go ONLY through the
// database functions volunteer_shift_staff_edit / _delete, which name the
// staff account; a trigger records every edit and deletion in the append-only
// volunteer_shift_audit (old and new values; a deleted shift's whole row).
// Nothing here updates or deletes a finished shift directly.
//
// Isolation: every volunteer query is filtered by the volunteer id from the
// session, never one from the request, and returns the VolunteerShift shape
// (no staff ids, no notes, no coordinates, nobody else's rows). Volunteers
// cannot change their own hours: they can only start and end a shift, at the
// server's time.
//
// Auto-close: there is no cron (Vercel Hobby cron limits once blocked every
// build). A shift left open longer than auto_close_shift_after_hours is closed
// at clock_in + that many hours, marked auto_closed, whenever it is next read
// or written by any of the functions below.
import type { SupabaseClient } from "@supabase/supabase-js";
import { canClockIn, checked, VolunteerAuthUnavailable, type VolunteerSafe } from "./volunteerAuth";
import {
  checkLocation, computeTotals, fromShelterWallTime, nextDate, shelterDate, shiftFlags, shiftMinutes, toVolunteerShift,
  type ClockInLocation, type GeofenceSettings, type HoursTotals, type LocationCheck, type ShiftFlag, type ShiftRow, type VolunteerShift,
} from "./volunteerHours";

const SHIFT_COLUMNS = "id, volunteer_id, platform_customer_id, clock_in, clock_out, source, auto_closed, auto_closed_at, location_check, clock_in_distance_m, clock_in_accuracy_m, notes";

const PAGE = 1000; // PostgREST's default row cap; read in pages so all-time totals never silently stop at it.
const IN_CHUNK = 100; // ids per .in() filter, to keep request URLs short
export const RECENT_SHIFTS = 25;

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

/** Ids of this volunteer's shifts whose times staff have changed (a note-only change is not shown to them). */
async function timesEditedFor(db: SupabaseClient, volunteerId: string): Promise<Set<string>> {
  const { data } = checked(await db.from("volunteer_shift_audit").select("shift_id, old_values")
    .eq("volunteer_id", volunteerId).eq("action", "edit").limit(5000), "read shift edits");
  const ids = new Set<string>();
  for (const a of (data ?? []) as { shift_id: string; old_values: Record<string, unknown> | null }[]) {
    if (a.old_values && ("clock_in" in a.old_values || "clock_out" in a.old_values)) ids.add(a.shift_id);
  }
  return ids;
}

export async function myHours(db: SupabaseClient, v: VolunteerSafe, now: Date): Promise<MyHours> {
  const settings = await getVolunteerSettings(db, v.platform_customer_id);
  const closedIds = await autoCloseStale(db, { volunteer_id: v.id }, settings.auto_close_shift_after_hours, now);
  const rows = await allShiftsFor(db, v.id);
  const edited = await timesEditedFor(db, v.id);
  const shown = (r: ShiftRow) => toVolunteerShift(r, edited.has(r.id));
  const open = rows.find((r) => !r.clock_out) ?? null;
  return {
    open: open ? shown(open) : null,
    totals: computeTotals(rows, now),
    recent: rows.filter((r) => r.clock_out).slice(0, RECENT_SHIFTS).map(shown),
    auto_close_hours: settings.auto_close_shift_after_hours,
    auto_closed_now: rows.filter((r) => closedIds.includes(r.id)).map(shown),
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
  return ((data ?? []) as ShiftRow[]).map((r) => toVolunteerShift(r));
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

export function isShiftId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id);
}

export interface StaffShiftItem {
  id: string;
  volunteer_id: string;
  volunteer_name: string;
  clock_in: string;
  clock_out: string | null;
  minutes: number | null;
  source: string;
  location_check: LocationCheck | null;
  distance_m: number | null;
  accuracy_m: number | null;
  auto_closed: boolean;
  flags: ShiftFlag[];
  note: string | null;
  /** Recorded edits of this shift (times or note), and the latest. */
  edits: number;
  last_edited_at: string | null;
}

export interface ShiftFilters { volunteer_id: string | null; from: string; to: string }

export const LIST_LIMIT = 1000;
export const DEFAULT_RANGE_DAYS = 30;
export const MAX_RANGE_DAYS = 3660;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** volunteer_id (optional), from / to (shelter dates, inclusive; default the last 30 days). Null if malformed. */
export function parseShiftFilters(q: URLSearchParams, now: Date): ShiftFilters | null {
  const today = shelterDate(now);
  const to = q.get("to") || today;
  const from = q.get("from") || shelterDate(new Date(now.getTime() - (DEFAULT_RANGE_DAYS - 1) * 86400_000));
  const volunteer_id = q.get("volunteer_id") || null;
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to || !fromShelterWallTime(from) || !fromShelterWallTime(to)) return null;
  if ((fromShelterWallTime(to)!.getTime() - fromShelterWallTime(from)!.getTime()) / 86400_000 > MAX_RANGE_DAYS) return null;
  if (volunteer_id !== null && !/^[A-Za-z0-9-]{1,64}$/.test(volunteer_id)) return null;
  return { volunteer_id, from, to };
}

async function editCounts(db: SupabaseClient, customerId: string, ids: string[]): Promise<Map<string, { n: number; last: string }>> {
  const out = new Map<string, { n: number; last: string }>();
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data } = checked(await db.from("volunteer_shift_audit").select("shift_id, changed_at")
      .eq("platform_customer_id", customerId).eq("action", "edit").in("shift_id", ids.slice(i, i + IN_CHUNK)), "read shift edits");
    for (const a of (data ?? []) as { shift_id: string; changed_at: string }[]) {
      const cur = out.get(a.shift_id);
      out.set(a.shift_id, { n: (cur?.n ?? 0) + 1, last: !cur || a.changed_at > cur.last ? a.changed_at : cur.last });
    }
  }
  return out;
}

function toStaffItem(r: ShiftRow, names: Map<string, string>, edits: Map<string, { n: number; last: string }>): StaffShiftItem {
  return {
    id: r.id,
    volunteer_id: r.volunteer_id,
    volunteer_name: names.get(r.volunteer_id) ?? "(unknown volunteer)",
    clock_in: r.clock_in,
    clock_out: r.clock_out,
    minutes: shiftMinutes(r),
    source: r.source,
    location_check: r.location_check ?? null,
    distance_m: r.clock_in_distance_m ?? null,
    accuracy_m: r.clock_in_accuracy_m ?? null,
    auto_closed: !!r.auto_closed,
    flags: shiftFlags(r),
    note: r.notes ?? null,
    edits: edits.get(r.id)?.n ?? 0,
    last_edited_at: edits.get(r.id)?.last ?? null,
  };
}

async function volunteerNames(db: SupabaseClient, customerId: string): Promise<{ list: { id: string; name: string; status: string }[]; names: Map<string, string> }> {
  const { data } = checked(await db.from("volunteers").select("id, first_name, last_name, status")
    .eq("platform_customer_id", customerId).order("last_name", { ascending: true }), "read volunteers");
  const list = ((data ?? []) as { id: string; first_name: string; last_name: string; status: string }[])
    .map((v) => ({ id: v.id, name: `${v.first_name} ${v.last_name}`.trim(), status: v.status }));
  return { list, names: new Map(list.map((v) => [v.id, v.name])) };
}

/** Every shift of this customer in the date range (optionally one volunteer's), newest first, flags shown, nothing blocked. */
export async function listShifts(db: SupabaseClient, customerId: string, f: ShiftFilters, now: Date) {
  const settings = await getVolunteerSettings(db, customerId);
  await autoCloseStale(db, { platform_customer_id: customerId }, settings.auto_close_shift_after_hours, now);

  let q = db.from("volunteer_shifts").select(SHIFT_COLUMNS).eq("platform_customer_id", customerId)
    .gte("clock_in", fromShelterWallTime(f.from)!.toISOString())
    .lt("clock_in", fromShelterWallTime(nextDate(f.to))!.toISOString());
  if (f.volunteer_id) q = q.eq("volunteer_id", f.volunteer_id);
  const { data } = checked(await q.order("clock_in", { ascending: false }).limit(LIST_LIMIT + 1), "read shifts");
  const rows = ((data ?? []) as ShiftRow[]).slice(0, LIST_LIMIT);

  const { list, names } = await volunteerNames(db, customerId);
  const edits = await editCounts(db, customerId, rows.map((r) => r.id));
  const items = rows.map((r) => toStaffItem(r, names, edits));
  return {
    filters: f,
    items,
    truncated: ((data ?? []) as unknown[]).length > LIST_LIMIT,
    total_minutes: items.reduce((s, i) => s + (i.minutes ?? 0), 0),
    volunteers: list,
    radius_m: settings.geofence_radius_meters,
    geofence_set: settings.geofence_lat != null && settings.geofence_lng != null,
    auto_close_hours: settings.auto_close_shift_after_hours,
  };
}

export interface ShiftAuditEntry {
  action: "edit" | "delete";
  changed_at: string;
  changed_by_username: string | null;
  changed_by_role: string | null;
  db_role: string;
  reason: string | null;
  old_values: Record<string, unknown>;
  new_values: Record<string, unknown> | null;
}

/** The recorded edits (and deletion, if any) of one of this customer's shifts, oldest first. */
export async function shiftHistory(db: SupabaseClient, customerId: string, shiftId: string): Promise<ShiftAuditEntry[]> {
  const { data } = checked(await db.from("volunteer_shift_audit")
    .select("action, changed_at, changed_by_username, changed_by_role, db_role, reason, old_values, new_values")
    .eq("platform_customer_id", customerId).eq("shift_id", shiftId).order("changed_at", { ascending: true }), "read shift history");
  return (data ?? []) as ShiftAuditEntry[];
}

export const MAX_SHIFT_HOURS = 24;
export const MAX_NOTE = 1000;

export interface EditRequest { id: string; clock_in: Date | null; clock_out: Date | null; set_note: boolean; note: string | null }

/** { id, clock_in?, clock_out?, note? }: times as ISO instants; note "" clears it. Null if malformed or empty. */
export function parseEditRequest(body: unknown): EditRequest | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!isShiftId(b.id)) return null;
  const time = (v: unknown): Date | null | undefined => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string" || v.length > 40) return undefined;
    const d = new Date(v);
    return Number.isFinite(d.getTime()) ? d : undefined;
  };
  const clock_in = time(b.clock_in), clock_out = time(b.clock_out);
  if (clock_in === undefined || clock_out === undefined) return null;
  const set_note = "note" in b;
  if (set_note && b.note !== null && (typeof b.note !== "string" || b.note.length > MAX_NOTE)) return null;
  const note = set_note && typeof b.note === "string" ? b.note.trim() || null : null;
  if (!clock_in && !clock_out && !set_note) return null;
  return { id: b.id, clock_in, clock_out, set_note, note };
}

export type EditResult =
  | { ok: true; item: StaffShiftItem }
  | { ok: false; error: "not_found" }
  | { ok: false; error: "invalid_times"; message: string };

/**
 * Staff edit of times and/or note, through volunteer_shift_staff_edit so the
 * audit record names `staffId` (the signed session's account, never a value
 * from the request). Scoped to the staff account's customer.
 */
export async function staffEditShift(db: SupabaseClient, customerId: string, staffId: string, e: EditRequest, now: Date): Promise<EditResult> {
  const { data: cur } = checked(await db.from("volunteer_shifts").select(SHIFT_COLUMNS)
    .eq("id", e.id).eq("platform_customer_id", customerId).maybeSingle(), "read shift");
  const row = cur as ShiftRow | null;
  if (!row) return { ok: false, error: "not_found" };

  const clockIn = e.clock_in ?? new Date(row.clock_in);
  const clockOut = e.clock_out ?? (row.clock_out ? new Date(row.clock_out) : null);
  const soon = now.getTime() + 5 * 60_000;
  if (clockIn.getTime() > soon || (clockOut && clockOut.getTime() > soon)) return { ok: false, error: "invalid_times", message: "A shift can't be in the future." };
  if (clockOut && clockOut.getTime() <= clockIn.getTime()) return { ok: false, error: "invalid_times", message: "Clock-out must be after clock-in." };
  if (clockOut && clockOut.getTime() - clockIn.getTime() > MAX_SHIFT_HOURS * 3600_000) return { ok: false, error: "invalid_times", message: `A shift can't be longer than ${MAX_SHIFT_HOURS} hours.` };

  const { data } = checked(await db.rpc("volunteer_shift_staff_edit", {
    p_customer_id: customerId, p_shift_id: e.id, p_staff_id: staffId,
    p_clock_in: e.clock_in ? e.clock_in.toISOString() : null,
    p_clock_out: e.clock_out ? e.clock_out.toISOString() : null,
    p_set_note: e.set_note, p_note: e.note,
  }), "edit shift");
  const updated = ((data ?? []) as ShiftRow[])[0];
  if (!updated) return { ok: false, error: "not_found" };
  const { names } = await volunteerNames(db, customerId);
  return { ok: true, item: toStaffItem(updated, names, await editCounts(db, customerId, [updated.id])) };
}

export type DeleteResult = { ok: true } | { ok: false; error: "not_found" | "in_use" };

/** Staff deletion, through volunteer_shift_staff_delete: the audit record keeps the whole row and names `staffId`. */
export async function staffDeleteShift(db: SupabaseClient, customerId: string, staffId: string, id: string, reason: string | null): Promise<DeleteResult> {
  const res = await db.rpc("volunteer_shift_staff_delete", { p_customer_id: customerId, p_shift_id: id, p_staff_id: staffId, p_reason: reason });
  // An animal activity logged against the shift holds it in place (foreign key): say so, don't hide it.
  if (res.error && (res.error as { code?: string }).code === "23503") return { ok: false, error: "in_use" };
  const { data } = checked(res, "delete shift");
  return ((data ?? []) as unknown[]).length ? { ok: true } : { ok: false, error: "not_found" };
}

export function parseDeleteRequest(body: unknown): { id: string; reason: string | null } | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!isShiftId(b.id)) return null;
  if (b.reason !== undefined && b.reason !== null && (typeof b.reason !== "string" || b.reason.length > MAX_NOTE)) return null;
  return { id: b.id, reason: typeof b.reason === "string" ? b.reason.trim() || null : null };
}
