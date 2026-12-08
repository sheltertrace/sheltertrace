// Volunteer hours: the rules for what counts, shared by the server routes and
// the pages. Pure functions only (no database, no browser APIs).
//
// A shift counts as soon as it is logged and closed: there is no review step.
// Staff look at exceptions (flags below) and may correct or delete a shift;
// every such change is recorded in volunteer_shift_audit by the database.

export const SHELTER_TIME_ZONE = "America/New_York";

export type LocationCheck = "inside" | "outside" | "denied" | "unavailable" | "no_geofence";

/** volunteer_shifts columns the hours code reads. */
export interface ShiftRow {
  id: string;
  volunteer_id: string;
  platform_customer_id?: string;
  clock_in: string;
  clock_out: string | null;
  source: string;
  auto_closed?: boolean | null;
  auto_closed_at?: string | null;
  location_check?: LocationCheck | null;
  clock_in_distance_m?: number | null;
  clock_in_accuracy_m?: number | null;
  /** Staff note. Staff only: never in a VolunteerShift. */
  notes?: string | null;
}

/** What a volunteer is shown about one of their own shifts. No staff ids, notes or coordinates. */
export interface VolunteerShift {
  id: string;
  clock_in: string;
  clock_out: string | null;
  minutes: number | null;
  source: string;
  auto_closed: boolean;
  location_check: LocationCheck | null;
  /** Staff have changed this shift's times (not who, not the note). */
  edited: boolean;
}

export function shiftMinutes(row: Pick<ShiftRow, "clock_in" | "clock_out">): number | null {
  if (!row.clock_out) return null;
  const ms = new Date(row.clock_out).getTime() - new Date(row.clock_in).getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60000) : 0;
}

export type ShiftFlag = "auto_closed" | "outside_geofence" | "no_location";

/** Worth a look, never a block: the hours count either way. */
export function shiftFlags(row: ShiftRow): ShiftFlag[] {
  const flags: ShiftFlag[] = [];
  if (row.location_check === "outside") flags.push("outside_geofence");
  if (row.location_check === "denied" || row.location_check === "unavailable") flags.push("no_location");
  if (row.auto_closed) flags.push("auto_closed");
  return flags;
}

export function toVolunteerShift(row: ShiftRow, edited = false): VolunteerShift {
  return {
    id: row.id,
    clock_in: row.clock_in,
    clock_out: row.clock_out,
    minutes: shiftMinutes(row),
    source: row.source,
    auto_closed: !!row.auto_closed,
    location_check: row.location_check ?? null,
    edited,
  };
}

// ── Totals ───────────────────────────────────────────────────────────────────

/** Minutes of closed shifts in each period. An open shift counts once it is clocked out. */
export interface HoursTotals { week: number; month: number; year: number; all: number }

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

/** A shift belongs to the period its clock-in falls in, by the shelter's calendar. */
export function computeTotals(rows: ShiftRow[], now: Date): HoursTotals {
  const starts = periodStarts(now);
  const totals: HoursTotals = { week: 0, month: 0, year: 0, all: 0 };
  for (const row of rows) {
    if (!row.clock_out) continue;
    const minutes = shiftMinutes(row) ?? 0;
    const day = shelterDate(row.clock_in);
    totals.all += minutes;
    if (day >= starts.year) totals.year += minutes;
    if (day >= starts.month) totals.month += minutes;
    if (day >= starts.week) totals.week += minutes;
  }
  return totals;
}

// ── Shelter wall time (staff edit times as the shelter's clock reads) ────────

const WALL = new Intl.DateTimeFormat("en-US", {
  timeZone: SHELTER_TIME_ZONE, hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
function wallParts(instant: Date): Record<string, number> {
  return Object.fromEntries(WALL.formatToParts(instant).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
}
function offsetMs(instant: Date): number {
  const p = wallParts(instant);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant.getTime() / 1000) * 1000;
}

/** "YYYY-MM-DDTHH:mm" as the shelter's clock shows it (for a datetime-local input). */
export function toShelterWallTime(instant: string | Date): string {
  const p = wallParts(new Date(instant));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month)}-${two(p.day)}T${two(p.hour)}:${two(p.minute)}`;
}

/** The instant a shelter wall time ("YYYY-MM-DDTHH:mm" or "YYYY-MM-DD" = midnight) denotes, or null if malformed. */
export function fromShelterWallTime(local: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0)];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let t = guess - offsetMs(new Date(guess));
  t = guess - offsetMs(new Date(t)); // second pass settles DST transitions
  return new Date(t);
}

/** The day after a "YYYY-MM-DD" date. */
export function nextDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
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
