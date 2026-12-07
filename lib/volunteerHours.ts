// Volunteer hours: the rules for what counts, shared by the server routes and
// the pages. Pure functions only (no database, no browser APIs).
//
// The one rule that matters: a shift counts as banked hours only when staff
// have verified it. Pending, auto-closed, rejected and open shifts never add
// to a verified total.

export const SHELTER_TIME_ZONE = "America/New_York";

export type LocationCheck = "inside" | "outside" | "denied" | "unavailable" | "no_geofence";
export type ShiftStatus = "open" | "pending" | "verified" | "rejected";

/** volunteer_shifts columns the hours code reads. */
export interface ShiftRow {
  id: string;
  volunteer_id: string;
  platform_customer_id?: string;
  clock_in: string;
  clock_out: string | null;
  source: string;
  verified: boolean;
  verified_at?: string | null;
  rejected_at?: string | null;
  auto_closed?: boolean | null;
  auto_closed_at?: string | null;
  location_check?: LocationCheck | null;
  clock_in_distance_m?: number | null;
  clock_in_accuracy_m?: number | null;
  review_note?: string | null;
}

/** What a volunteer is shown about one of their own shifts. No staff ids, no coordinates. */
export interface VolunteerShift {
  id: string;
  clock_in: string;
  clock_out: string | null;
  minutes: number | null;
  source: string;
  status: ShiftStatus;
  auto_closed: boolean;
  location_check: LocationCheck | null;
  review_note: string | null;
}

export function shiftStatus(row: ShiftRow): ShiftStatus {
  if (!row.clock_out) return "open";
  if (row.rejected_at) return "rejected";
  // Strictly true: a truthy string or 1 from a bad row is not a verification.
  if (row.verified === true) return "verified";
  return "pending";
}

export function shiftMinutes(row: Pick<ShiftRow, "clock_in" | "clock_out">): number | null {
  if (!row.clock_out) return null;
  const ms = new Date(row.clock_out).getTime() - new Date(row.clock_in).getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60000) : 0;
}

/** Flags staff should look at before verifying. */
export function shiftFlags(row: ShiftRow): string[] {
  const flags: string[] = [];
  if (row.auto_closed) flags.push("auto_closed");
  if (row.location_check === "outside") flags.push("outside_geofence");
  if (row.location_check === "denied") flags.push("location_denied");
  if (row.location_check === "unavailable") flags.push("location_unavailable");
  return flags;
}

export function toVolunteerShift(row: ShiftRow): VolunteerShift {
  const status = shiftStatus(row);
  return {
    id: row.id,
    clock_in: row.clock_in,
    clock_out: row.clock_out,
    minutes: shiftMinutes(row),
    source: row.source,
    status,
    auto_closed: !!row.auto_closed,
    location_check: row.location_check ?? null,
    review_note: status === "rejected" ? row.review_note ?? null : null,
  };
}

// ── Totals ───────────────────────────────────────────────────────────────────

export interface PeriodTotals {
  /** Minutes staff have verified. The only number that counts. */
  verified: number;
  /** Minutes waiting for staff, from shifts the volunteer clocked out of. */
  pending: number;
  /** Minutes waiting for staff, from shifts closed automatically because nobody clocked out. */
  pending_auto_closed: number;
}
export interface HoursTotals { week: PeriodTotals; month: PeriodTotals; year: PeriodTotals; all: PeriodTotals }

/** The calendar date (YYYY-MM-DD) of an instant at the shelter. */
export function shelterDate(instant: string | Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: SHELTER_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(instant));
}

/** Start dates (YYYY-MM-DD, shelter time) of the week (Sunday), month and year containing `now`. */
export function periodStarts(now: Date): { week: string; month: string; year: string } {
  const today = shelterDate(now);
  const [y, m, d] = today.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  const weekStart = new Date(Date.UTC(y, m - 1, d - dow)).toISOString().slice(0, 10);
  return { week: weekStart, month: `${today.slice(0, 7)}-01`, year: `${today.slice(0, 4)}-01-01` };
}

const zero = (): PeriodTotals => ({ verified: 0, pending: 0, pending_auto_closed: 0 });

/** A shift belongs to the period its clock-in falls in, by the shelter's calendar. */
export function computeTotals(rows: ShiftRow[], now: Date): HoursTotals {
  const starts = periodStarts(now);
  const totals: HoursTotals = { week: zero(), month: zero(), year: zero(), all: zero() };
  for (const row of rows) {
    const status = shiftStatus(row);
    if (status === "open" || status === "rejected") continue;
    const minutes = shiftMinutes(row) ?? 0;
    const bucket: keyof PeriodTotals = status === "verified" ? "verified" : row.auto_closed ? "pending_auto_closed" : "pending";
    const day = shelterDate(row.clock_in);
    totals.all[bucket] += minutes;
    if (day >= starts.year) totals.year[bucket] += minutes;
    if (day >= starts.month) totals.month[bucket] += minutes;
    if (day >= starts.week) totals.week[bucket] += minutes;
  }
  return totals;
}

export function formatMinutes(minutes: number | null | undefined): string {
  if (minutes == null) return "—";
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function formatShelterTime(instant: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: SHELTER_TIME_ZONE, ...opts }).format(new Date(instant));
}

// ── Geofence ─────────────────────────────────────────────────────────────────

export interface GeofenceSettings { geofence_lat: number | null; geofence_lng: number | null; geofence_radius_meters: number }

/** What the phone reported. `lat`/`lng` only when it produced a position. */
export type ClockInLocation =
  | { status: "ok"; lat: number; lng: number; accuracy_m?: number | null }
  | { status: "denied" }
  | { status: "unavailable" };

export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface LocationResult {
  location_check: LocationCheck;
  distance_m: number | null;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
}

/** Never blocks: it only decides how the clock-in is recorded and flagged. */
export function checkLocation(settings: GeofenceSettings, loc: ClockInLocation): LocationResult {
  if (loc.status !== "ok") return { location_check: loc.status, distance_m: null, lat: null, lng: null, accuracy_m: null };
  const accuracy_m = loc.accuracy_m != null && Number.isFinite(loc.accuracy_m) ? Math.round(loc.accuracy_m) : null;
  if (settings.geofence_lat == null || settings.geofence_lng == null) {
    return { location_check: "no_geofence", distance_m: null, lat: loc.lat, lng: loc.lng, accuracy_m };
  }
  const distance = Math.round(distanceMeters(settings.geofence_lat, settings.geofence_lng, loc.lat, loc.lng));
  return {
    location_check: distance <= settings.geofence_radius_meters ? "inside" : "outside",
    distance_m: distance, lat: loc.lat, lng: loc.lng, accuracy_m,
  };
}

/** Validates what a request claims the phone reported; null if malformed. */
export function parseClockInLocation(body: unknown): ClockInLocation | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.location === "denied") return { status: "denied" };
  if (b.location === "unavailable") return { status: "unavailable" };
  if (b.location !== "ok") return null;
  const lat = Number(b.lat), lng = Number(b.lng);
  if (typeof b.lat !== "number" || typeof b.lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const acc = typeof b.accuracy_m === "number" && Number.isFinite(b.accuracy_m) && b.accuracy_m >= 0 ? b.accuracy_m : null;
  return { status: "ok", lat, lng, accuracy_m: acc };
}
