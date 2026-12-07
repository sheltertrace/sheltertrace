// What counts as volunteer hours. The rule under test: only a shift staff have
// verified adds to a verified total. Everything else is pending or nothing.
import { describe, it, expect } from "vitest";
import {
  checkLocation, computeTotals, parseClockInLocation, periodStarts, shiftStatus, toVolunteerShift, type ShiftRow,
} from "../lib/volunteerHours";

const NOW = new Date("2026-12-07T15:00:00Z"); // Monday Dec 7, 10:00 at the shelter (EST)

let n = 0;
const shift = (o: Partial<ShiftRow>): ShiftRow => ({
  id: `s${++n}`, volunteer_id: "V-1", clock_in: "2026-12-07T13:00:00Z", clock_out: "2026-12-07T14:00:00Z",
  source: "app", verified: false, rejected_at: null, auto_closed: false, ...o,
});

describe("an unverified shift never counts as verified", () => {
  it("pending hours are reported as pending, not verified", () => {
    const t = computeTotals([shift({})], NOW);
    expect(t.all).toEqual({ verified: 0, pending: 60, pending_auto_closed: 0 });
  });
  it("truthy non-boolean `verified` values are not verifications", () => {
    for (const v of ["true", 1, "t", {}] as unknown[]) {
      const row = shift({ verified: v as boolean });
      expect(shiftStatus(row), String(v)).toBe("pending");
      expect(computeTotals([row], NOW).all.verified, String(v)).toBe(0);
    }
  });
  it("a verified row that is also rejected counts as rejected, never verified", () => {
    const row = shift({ verified: true, rejected_at: "2026-12-07T14:30:00Z" });
    expect(shiftStatus(row)).toBe("rejected");
    expect(computeTotals([row], NOW).all).toEqual({ verified: 0, pending: 0, pending_auto_closed: 0 });
  });
  it("an open shift counts nowhere, even if flagged verified", () => {
    const row = shift({ clock_out: null, verified: true });
    expect(shiftStatus(row)).toBe("open");
    expect(computeTotals([row], NOW).all).toEqual({ verified: 0, pending: 0, pending_auto_closed: 0 });
  });
  it("auto-closed shifts are pending in their own bucket until verified", () => {
    const auto = shift({ auto_closed: true, clock_in: "2026-12-07T05:00:00Z", clock_out: "2026-12-07T13:00:00Z" });
    expect(computeTotals([auto], NOW).all).toEqual({ verified: 0, pending: 0, pending_auto_closed: 480 });
    expect(computeTotals([{ ...auto, verified: true }], NOW).all).toEqual({ verified: 480, pending: 0, pending_auto_closed: 0 });
  });
  it("only verified minutes add up as verified", () => {
    const rows = [shift({ verified: true }), shift({}), shift({ rejected_at: "x" }), shift({ clock_out: null }), shift({ verified: true, clock_in: "2026-12-07T10:00:00Z", clock_out: "2026-12-07T10:30:00Z" })];
    expect(computeTotals(rows, NOW).all).toEqual({ verified: 90, pending: 60, pending_auto_closed: 0 });
  });
  it("the volunteer's view of a shift carries no staff ids or coordinates", () => {
    const v = toVolunteerShift({ ...shift({ verified: true }), verified_by: "STAFF-1", clock_in_lat: 1, clock_in_lng: 2, clock_in_distance_m: 5 } as ShiftRow);
    expect(Object.keys(v).sort()).toEqual(["auto_closed", "clock_in", "clock_out", "id", "location_check", "minutes", "review_note", "source", "status"]);
  });
  it("a staff note is shown only on a rejected shift", () => {
    expect(toVolunteerShift(shift({ review_note: "ok", verified: true })).review_note).toBeNull();
    expect(toVolunteerShift(shift({ review_note: "Not on schedule", rejected_at: "x" })).review_note).toBe("Not on schedule");
  });
});

describe("periods follow the shelter's calendar (America/New_York), week starting Sunday", () => {
  it("period starts for Monday Dec 7 2026", () => {
    expect(periodStarts(NOW)).toEqual({ week: "2026-12-06", month: "2026-12-01", year: "2026-01-01" });
  });
  it("a shift is placed by its local clock-in date, not UTC", () => {
    const verified = (clock_in: string) => shift({ verified: true, clock_in, clock_out: new Date(new Date(clock_in).getTime() + 3600_000).toISOString() });
    const rows = [
      verified("2026-12-06T04:30:00Z"), // Sat Dec 5 23:30 local: last week
      verified("2026-12-06T05:30:00Z"), // Sun Dec 6 00:30 local: this week
      verified("2026-12-01T04:00:00Z"), // Mon Nov 30 23:00 local: last month
      verified("2026-01-01T04:59:00Z"), // Dec 31 2025 23:59 local: last year
    ];
    const t = computeTotals(rows, NOW);
    expect(t.week.verified).toBe(60);
    expect(t.month.verified).toBe(120);
    expect(t.year.verified).toBe(180);
    expect(t.all.verified).toBe(240);
  });
});

describe("geofence never blocks, only flags", () => {
  const fence = { geofence_lat: 33.6, geofence_lng: -83.47, geofence_radius_meters: 200 };
  it("inside, outside, refused, unavailable, and no geofence set", () => {
    expect(checkLocation(fence, { status: "ok", lat: 33.6005, lng: -83.47, accuracy_m: 12.4 })).toMatchObject({ location_check: "inside", accuracy_m: 12 });
    const out = checkLocation(fence, { status: "ok", lat: 33.61, lng: -83.47 });
    expect(out.location_check).toBe("outside");
    expect(out.distance_m).toBeGreaterThan(1000);
    expect(checkLocation(fence, { status: "denied" })).toEqual({ location_check: "denied", distance_m: null, lat: null, lng: null, accuracy_m: null });
    expect(checkLocation(fence, { status: "unavailable" })).toMatchObject({ location_check: "unavailable", lat: null });
    expect(checkLocation({ ...fence, geofence_lat: null }, { status: "ok", lat: 1, lng: 2 })).toMatchObject({ location_check: "no_geofence", lat: 1, distance_m: null });
  });
  it("malformed location reports are refused", () => {
    for (const b of [null, {}, { location: "ok" }, { location: "ok", lat: "33", lng: -83 }, { location: "ok", lat: 91, lng: 0 }, { location: "ok", lat: 0, lng: 181 }, { location: "ok", lat: NaN, lng: 0 }, { location: "maybe" }]) {
      expect(parseClockInLocation(b), JSON.stringify(b)).toBeNull();
    }
    expect(parseClockInLocation({ location: "denied", lat: 1, lng: 2 })).toEqual({ status: "denied" });
  });
});
