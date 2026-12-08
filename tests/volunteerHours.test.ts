// What counts as volunteer hours. The rule under test: a shift counts as soon
// as it is logged and closed. There is no pending or verified state; flags are
// for staff to look at and never take hours away.
import { describe, it, expect } from "vitest";
import {
  checkLocation, computeTotals, fromShelterWallTime, nextDate, parseClockInLocation, periodStarts, shiftFlags,
  toShelterWallTime, toVolunteerShift, type ShiftRow,
} from "../lib/volunteerHours";

const NOW = new Date("2026-12-07T15:00:00Z"); // Monday Dec 7, 10:00 at the shelter (EST)

let n = 0;
const shift = (o: Partial<ShiftRow>): ShiftRow => ({
  id: `s${++n}`, volunteer_id: "V-1", clock_in: "2026-12-07T13:00:00Z", clock_out: "2026-12-07T14:00:00Z",
  source: "app", auto_closed: false, ...o,
});

describe("hours count when logged", () => {
  it("a closed shift counts in every period it falls in", () => {
    expect(computeTotals([shift({})], NOW)).toEqual({ week: 60, month: 60, year: 60, all: 60 });
  });
  it("flagged shifts count the same: outside the geofence, no location, auto-closed", () => {
    const rows = [
      shift({ location_check: "outside" }),
      shift({ location_check: "denied" }),
      shift({ location_check: "unavailable" }),
      shift({ auto_closed: true, clock_in: "2026-12-07T05:00:00Z", clock_out: "2026-12-07T13:00:00Z" }),
    ];
    expect(computeTotals(rows, NOW).all).toBe(60 * 3 + 480);
  });
  it("an open shift counts once it is clocked out, not before", () => {
    expect(computeTotals([shift({ clock_out: null })], NOW).all).toBe(0);
  });
  it("totals are plain numbers: no pending or verified split", () => {
    const t = computeTotals([shift({})], NOW);
    for (const v of Object.values(t)) expect(typeof v).toBe("number");
  });
  it("flags: outside geofence, no location (refused or unavailable), auto-closed", () => {
    expect(shiftFlags(shift({ location_check: "outside" }))).toEqual(["outside_geofence"]);
    expect(shiftFlags(shift({ location_check: "denied" }))).toEqual(["no_location"]);
    expect(shiftFlags(shift({ location_check: "unavailable" }))).toEqual(["no_location"]);
    expect(shiftFlags(shift({ auto_closed: true }))).toEqual(["auto_closed"]);
    expect(shiftFlags(shift({ location_check: "inside" }))).toEqual([]);
    expect(shiftFlags(shift({ location_check: "no_geofence" }))).toEqual([]);
  });
  it("the volunteer's view of a shift carries no staff ids, notes or coordinates, and no review status", () => {
    const v = toVolunteerShift({ ...shift({ notes: "seen on camera" }), verified_by: "STAFF-1", clock_in_lat: 1, clock_in_lng: 2, clock_in_distance_m: 5 } as ShiftRow, true);
    expect(Object.keys(v).sort()).toEqual(["auto_closed", "clock_in", "clock_out", "edited", "id", "location_check", "minutes", "source"]);
    expect(JSON.stringify(v)).not.toContain("seen on camera");
    expect(v.edited).toBe(true);
  });
});

describe("shelter wall time (staff edit times as the shelter's clock reads them)", () => {
  it("round-trips in winter (EST) and summer (EDT)", () => {
    expect(fromShelterWallTime("2026-12-07T10:00")!.toISOString()).toBe("2026-12-07T15:00:00.000Z");
    expect(fromShelterWallTime("2026-07-04T10:00")!.toISOString()).toBe("2026-07-04T14:00:00.000Z");
    expect(toShelterWallTime("2026-12-07T15:00:00Z")).toBe("2026-12-07T10:00");
    expect(toShelterWallTime("2026-07-04T14:00:00Z")).toBe("2026-07-04T10:00");
  });
  it("a bare date is shelter midnight", () => {
    expect(fromShelterWallTime("2026-12-07")!.toISOString()).toBe("2026-12-07T05:00:00.000Z");
  });
  it("malformed wall times are refused", () => {
    for (const s of ["", "2026-13-01", "2026-12-07T25:00", "12/07/2026", "2026-12-07T10:00Z"]) expect(fromShelterWallTime(s), s).toBeNull();
  });
  it("next date crosses months and years", () => {
    expect(nextDate("2026-12-31")).toBe("2027-01-01");
    expect(nextDate("2026-02-28")).toBe("2026-03-01");
  });
});

describe("periods follow the shelter's calendar (America/New_York), week starting Sunday", () => {
  it("period starts for Monday Dec 7 2026", () => {
    expect(periodStarts(NOW)).toEqual({ week: "2026-12-06", month: "2026-12-01", year: "2026-01-01" });
  });
  it("a shift is placed by its local clock-in date, not UTC", () => {
    const hour = (clock_in: string) => shift({ clock_in, clock_out: new Date(new Date(clock_in).getTime() + 3600_000).toISOString() });
    const rows = [
      hour("2026-12-06T04:30:00Z"), // Sat Dec 5 23:30 local: last week
      hour("2026-12-06T05:30:00Z"), // Sun Dec 6 00:30 local: this week
      hour("2026-12-01T04:00:00Z"), // Mon Nov 30 23:00 local: last month
      hour("2026-01-01T04:59:00Z"), // Dec 31 2025 23:59 local: last year
    ];
    expect(computeTotals(rows, NOW)).toEqual({ week: 60, month: 120, year: 180, all: 240 });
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
