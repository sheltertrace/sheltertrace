// /api/volunteer/shifts* and /api/volunteer/staff/shifts*, against the
// in-memory fake. Covers: a volunteer sees only their own shifts and can act
// only on their own; unverified hours never show as verified; one open shift;
// location flags; auto-close on read/write; the staff queue's role gate and
// review stamping.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { FakeSupabase } from "./helpers/fakeSupabase";

const state = vi.hoisted(() => ({ fake: null as unknown }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => state.fake }));
// Staff tokens → accounts as staff_verify_session would return them (the real
// signed-session check is exercised in emailLock.test.ts and staffSessionSigning.test.ts).
const STAFF: Record<string, { id: string; role: string; platform_customer_id: string | null }> = {
  "tok-admin": { id: "STAFF-ADMIN", role: "Administrator", platform_customer_id: null },
  "tok-coord": { id: "STAFF-COORD", role: "Auxiliary Officer / Volunteer Coordinator", platform_customer_id: "cdd3410d-f112-4be8-acb6-15b1e103815d" },
  "tok-officer": { id: "STAFF-OFF", role: "Officer", platform_customer_id: null },
  "tok-vettech": { id: "STAFF-VT", role: "Vet Tech", platform_customer_id: null },
  "tok-clinicadmin": { id: "STAFF-CA", role: "Clinic Admin", platform_customer_id: null },
  "tok-volunteer-staff": { id: "STAFF-VOL", role: "Volunteer", platform_customer_id: null },
};
vi.mock("@/lib/courtPacket/serverAuth", () => ({
  staffSessionAccount: async (t: string | null) => (t && STAFF[t]) || null,
  verifyStaffSession: async (t: string | null) => !!(t && STAFF[t]),
}));

import { NextRequest } from "next/server";
import { GET as myShifts } from "../app/api/volunteer/shifts/route";
import { POST as clockInRoute } from "../app/api/volunteer/shifts/clock-in/route";
import { POST as clockOutRoute } from "../app/api/volunteer/shifts/clock-out/route";
import { GET as queueRoute } from "../app/api/volunteer/staff/shifts/route";
import { POST as reviewRoute } from "../app/api/volunteer/staff/shifts/review/route";

const MCAS = "cdd3410d-f112-4be8-acb6-15b1e103815d";
const OTHER = "fa08e041-ac36-4693-b0ce-7163abf7aa8f";
const SHELTER = { lat: 33.5951, lng: -83.4679 };
const HOUR = 3600_000;
const ago = (h: number) => new Date(Date.now() - h * HOUR).toISOString();

let fake: FakeSupabase;

const vCookie = (who: "vera" | "walt") => `v_session=${who}-token`;
const req = (url: string, o: { body?: unknown; cookie?: string; staff?: string } = {}) =>
  new NextRequest(`https://example.test${url}`, {
    method: o.body === undefined ? "GET" : "POST",
    body: o.body === undefined ? undefined : typeof o.body === "string" ? o.body : JSON.stringify(o.body),
    headers: { "content-type": "application/json", ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.staff ? { "x-staff-token": o.staff } : {}) },
  });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const shifts = () => fake.rows("volunteer_shifts");

function seed() {
  fake = new FakeSupabase();
  state.fake = fake;
  fake.uniques.set("volunteer_shifts", [(r) => (r.clock_out == null ? `open:${r.volunteer_id}` : null)]);
  fake.seed("volunteer_settings", [{ platform_customer_id: MCAS, geofence_lat: SHELTER.lat, geofence_lng: SHELTER.lng, geofence_radius_meters: 200, auto_close_shift_after_hours: 8 }]);
  fake.seed("volunteers", [
    { id: "V-1", platform_customer_id: MCAS, email: "vera@example.com", first_name: "Vera", last_name: "Test", phone: "555-0101", status: "active", handling_level: 1, staff_notes: "vera internal", created_at: "x" },
    { id: "V-2", platform_customer_id: MCAS, email: "walt@example.com", first_name: "Walt", last_name: "Other", phone: "555-0202", status: "active", handling_level: 2, staff_notes: "walt internal", created_at: "x" },
    { id: "V-9", platform_customer_id: OTHER, email: "olga@example.com", first_name: "Olga", last_name: "Elsewhere", phone: null, status: "active", handling_level: 1, staff_notes: null, created_at: "x" },
    { id: "V-3", platform_customer_id: MCAS, email: "ina@example.com", first_name: "Ina", last_name: "Active", phone: null, status: "inactive", handling_level: 1, staff_notes: null, created_at: "x" },
  ]);
  const session = (id: string, vid: string, token: string) => ({ id, volunteer_id: vid, token_hash: createHash("sha256").update(token).digest("hex"), expires_at: new Date(Date.now() + HOUR).toISOString(), revoked_at: null });
  fake.seed("volunteer_login_sessions", [session("S-1", "V-1", "vera-token"), session("S-2", "V-2", "walt-token"), session("S-3", "V-3", "ina-token")]);
  // Walt's history: one verified shift, one pending, one rejected with a note, and an open shift.
  fake.seed("volunteer_shifts", [
    { id: "W-VER", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(30), clock_out: ago(27), source: "app", verified: true, verified_by: "STAFF-ADMIN", verified_at: ago(20), rejected_at: null, auto_closed: false, location_check: "inside", clock_in_lat: 33.5951, clock_in_lng: -83.4679, review_note: null },
    { id: "W-PEND", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(10), clock_out: ago(9), source: "app", verified: false, rejected_at: null, auto_closed: false, location_check: "outside", clock_in_distance_m: 5000, review_note: null },
    { id: "W-REJ", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(50), clock_out: ago(49), source: "app", verified: false, rejected_by: "STAFF-ADMIN", rejected_at: ago(40), auto_closed: false, location_check: "denied", review_note: "Walt was not scheduled" },
    { id: "W-OPEN", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(1), clock_out: null, source: "app", verified: false, rejected_at: null, auto_closed: false, location_check: "inside" },
    { id: "O-PEND", volunteer_id: "V-9", platform_customer_id: OTHER, clock_in: ago(5), clock_out: ago(4), source: "app", verified: false, rejected_at: null, auto_closed: false, location_check: "inside" },
  ]);
}

beforeEach(() => {
  seed();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const at = (where: "shelter" | "far") => where === "shelter"
  ? { location: "ok", lat: SHELTER.lat + 0.0005, lng: SHELTER.lng, accuracy_m: 15 }
  : { location: "ok", lat: SHELTER.lat + 0.05, lng: SHELTER.lng, accuracy_m: 15 };

describe("a volunteer sees only their own shifts", () => {
  it("My Hours contains nothing of another volunteer's: no shifts, names, contact details, notes or totals", async () => {
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })));
    expect(r.status).toBe(200);
    const text = JSON.stringify(r.body);
    for (const leak of ["W-VER", "W-PEND", "W-REJ", "W-OPEN", "O-PEND", "Walt", "Other", "walt@example.com", "555-0202", "Walt was not scheduled", "V-2", "Olga"]) {
      expect(text, leak).not.toContain(leak);
    }
    expect(r.body.open).toBeNull();
    expect(r.body.recent).toEqual([]);
    expect(r.body.totals.all).toEqual({ verified: 0, pending: 0, pending_auto_closed: 0 });
  });

  it("My Hours carries no staff ids, coordinates or internal notes even for their own shifts", async () => {
    fake.rows("volunteer_shifts").push({ id: "V1-VER", volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(5), clock_out: ago(4), source: "app", verified: true, verified_by: "STAFF-ADMIN", verified_at: ago(3), rejected_at: null, auto_closed: false, location_check: "inside", clock_in_lat: 33.5, clock_in_lng: -83.4 });
    const text = JSON.stringify((await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })))).body);
    for (const leak of ["STAFF-ADMIN", "verified_by", "clock_in_lat", "33.5", "-83.4", "vera internal", "staff_notes"]) expect(text, leak).not.toContain(leak);
  });

  it("another volunteer's open shift cannot be clocked out: 404, and it stays open", async () => {
    const r = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: "W-OPEN" } })));
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.body)).not.toContain("Walt");
    expect(shifts().find((s) => s.id === "W-OPEN")!.clock_out).toBeNull();
  });

  it("a volunteer_id in the request body is ignored: the shift is the session's volunteer's", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: { ...at("shelter"), volunteer_id: "V-2", platform_customer_id: OTHER } })));
    expect(r.status).toBe(201);
    const mine = shifts().filter((s) => s.id === r.body.shift.id)[0];
    expect(mine.volunteer_id).toBe("V-1");
    expect(mine.platform_customer_id).toBe(MCAS);
    expect(shifts().filter((s) => s.volunteer_id === "V-2" && s.clock_out == null)).toHaveLength(1); // Walt's open shift untouched
  });

  it("without a valid volunteer session every route is 401 and nothing is written", async () => {
    const before = JSON.stringify(shifts());
    for (const cookie of [undefined, "v_session=forged", "v_session="]) {
      expect((await myShifts(req("/api/volunteer/shifts", { cookie }))).status).toBe(401);
      expect((await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie, body: at("shelter") }))).status).toBe(401);
      expect((await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie, body: { shift_id: "W-OPEN" } }))).status).toBe(401);
    }
    expect(JSON.stringify(shifts())).toBe(before);
  });

  it("a staff token is not a volunteer session", async () => {
    expect((await myShifts(req("/api/volunteer/shifts", { staff: "tok-admin" }))).status).toBe(401);
  });
});

describe("clock in", () => {
  it("at the shelter: source app, coordinates and distance stored, unverified", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ ok: true, already_open: false, location_check: "inside", radius_m: 200 });
    expect(r.body.shift.status).toBe("open");
    const row = shifts().find((s) => s.id === r.body.shift.id)!;
    expect(row).toMatchObject({ source: "app", location_check: "inside", clock_in_lat: SHELTER.lat + 0.0005, clock_in_accuracy_m: 15 });
    expect(row.verified ?? false).toBe(false);
    expect(row.clock_in_distance_m).toBeLessThan(200);
  });

  it("outside the geofence: allowed, flagged outside with the distance", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("far") })));
    expect(r.status).toBe(201);
    expect(r.body.location_check).toBe("outside");
    expect(r.body.distance_m).toBeGreaterThan(5000);
    expect(shifts().find((s) => s.id === r.body.shift.id)!.location_check).toBe("outside");
  });

  it("location refused: allowed, no coordinates recorded, flagged denied", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: { location: "denied" } })));
    expect(r.status).toBe(201);
    const row = shifts().find((s) => s.id === r.body.shift.id)!;
    expect(row).toMatchObject({ location_check: "denied", clock_in_lat: null, clock_in_lng: null, clock_in_distance_m: null });
  });

  it("location unavailable: allowed and flagged", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: { location: "unavailable" } })));
    expect(r.status).toBe(201);
    expect(shifts().find((s) => s.id === r.body.shift.id)!.location_check).toBe("unavailable");
  });

  it("one open shift at a time: a second clock-in returns the open shift and creates nothing", async () => {
    const first = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    const second = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("far") })));
    expect(second.status).toBe(200);
    expect(second.body.already_open).toBe(true);
    expect(second.body.shift.id).toBe(first.body.shift.id);
    expect(shifts().filter((s) => s.volunteer_id === "V-1")).toHaveLength(1);
  });

  it("if the database's one-open-shift index fires first, the existing shift is returned", async () => {
    // Simulates the race: the open shift appears between the check and the insert.
    const q = fake.from.bind(fake);
    let reads = 0;
    fake.from = ((t: string) => {
      const query = q(t);
      if (t === "volunteer_shifts") {
        const origIs = query.is.bind(query);
        query.is = ((col: string, v: null) => {
          if (col === "clock_out" && ++reads === 2) { // the open-shift check: hide, then let the insert collide
            fake.rows("volunteer_shifts").push({ id: "RACE", volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(0), clock_out: null, source: "app", verified: false, location_check: "inside" });
            return origIs(col, v).eq("id", "no-such");
          }
          return origIs(col, v);
        }) as typeof query.is;
      }
      return query;
    }) as typeof fake.from;
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ already_open: true, shift: { id: "RACE" } });
    expect(shifts().filter((s) => s.volunteer_id === "V-1")).toHaveLength(1);
  });

  it("an inactive volunteer cannot clock in", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: "v_session=ina-token", body: at("shelter") })));
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("not_active");
    expect(shifts().filter((s) => s.volunteer_id === "V-3")).toHaveLength(0);
  });

  it("a malformed location report is refused without writing", async () => {
    const r = await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: { location: "ok", lat: "here" } }));
    expect(r.status).toBe(400);
    expect(shifts().filter((s) => s.volunteer_id === "V-1")).toHaveLength(0);
  });

  it("a database error is a 503, never a false success", async () => {
    fake.failing.set("volunteer_shifts", "permission denied for table volunteer_shifts");
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("clock out", () => {
  it("closes the shift as pending; a retried tap reports already closed", async () => {
    const opened = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    const out = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: opened.body.shift.id } })));
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ outcome: "clocked_out", shift: { status: "pending" } });
    const again = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: opened.body.shift.id } })));
    expect(again.body.outcome).toBe("already_closed");
  });
});

describe("auto-close: on the next read or write, never silently counted", () => {
  const openFor = (h: number) => fake.rows("volunteer_shifts").push({ id: `V1-OPEN-${h}`, volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(h), clock_out: null, source: "app", verified: false, rejected_at: null, auto_closed: false, location_check: "inside" });

  it("reading My Hours closes a 9-hour-old shift at clock-in + 8 h, marked auto-closed and pending", async () => {
    openFor(9);
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })));
    const row = shifts().find((s) => s.id === "V1-OPEN-9")!;
    expect(new Date(row.clock_out as string).getTime() - new Date(row.clock_in as string).getTime()).toBe(8 * HOUR);
    expect(row.auto_closed).toBe(true);
    expect(row.auto_closed_at).toBeTruthy();
    expect(r.body.open).toBeNull();
    expect(r.body.auto_closed_now).toHaveLength(1);
    expect(r.body.recent[0]).toMatchObject({ id: "V1-OPEN-9", status: "pending", auto_closed: true, minutes: 480 });
    expect(r.body.totals.all).toEqual({ verified: 0, pending: 0, pending_auto_closed: 480 });
  });

  it("a 7-hour-old shift stays open", async () => {
    openFor(7);
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })));
    expect(r.body.open.id).toBe("V1-OPEN-7");
    expect(shifts().find((s) => s.id === "V1-OPEN-7")!.clock_out).toBeNull();
  });

  it("clocking out of a stale shift reports auto-closed and keeps the 8-hour close, not now", async () => {
    openFor(10);
    const r = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: "V1-OPEN-10" } })));
    expect(r.body.outcome).toBe("auto_closed");
    expect(r.body.shift.minutes).toBe(480);
  });

  it("clocking in closes the stale shift first, then starts a new one", async () => {
    openFor(12);
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(r.status).toBe(201);
    expect(r.body.auto_closed_now.map((s: { id: string }) => s.id)).toEqual(["V1-OPEN-12"]);
    expect(shifts().find((s) => s.id === "V1-OPEN-12")!.auto_closed).toBe(true);
  });

  it("the staff queue also auto-closes, and shows the flag", async () => {
    openFor(9);
    const r = await json(await queueRoute(req("/api/volunteer/staff/shifts", { staff: "tok-admin" })));
    const item = r.body.items.find((i: { id: string }) => i.id === "V1-OPEN-9");
    expect(item).toMatchObject({ auto_closed: true, minutes: 480 });
    expect(item.flags).toContain("auto_closed");
  });
});

describe("staff verification queue", () => {
  it("is refused without a staff session, and to every role but the two allowed", async () => {
    expect((await queueRoute(req("/api/volunteer/staff/shifts"))).status).toBe(401);
    expect((await queueRoute(req("/api/volunteer/staff/shifts", { cookie: vCookie("vera") }))).status).toBe(401);
    expect((await queueRoute(req("/api/volunteer/staff/shifts", { staff: "tok-forged" }))).status).toBe(401);
    for (const t of ["tok-officer", "tok-vettech", "tok-clinicadmin", "tok-volunteer-staff"]) {
      expect((await queueRoute(req("/api/volunteer/staff/shifts", { staff: t }))).status, t).toBe(403);
      expect((await reviewRoute(req("/api/volunteer/staff/shifts/review", { staff: t, body: { ids: ["W-PEND"], action: "verify" } }))).status, t).toBe(403);
    }
    expect(shifts().find((s) => s.id === "W-PEND")!.verified).toBe(false);
    expect((await queueRoute(req("/api/volunteer/staff/shifts", { staff: "tok-admin" }))).status).toBe(200);
    expect((await queueRoute(req("/api/volunteer/staff/shifts", { staff: "tok-coord" }))).status).toBe(200);
  });

  it("lists this customer's closed, unreviewed shifts only, with name, duration, source and flags", async () => {
    const r = await json(await queueRoute(req("/api/volunteer/staff/shifts", { staff: "tok-admin" })));
    expect(r.body.items.map((i: { id: string }) => i.id)).toEqual(["W-PEND"]); // not verified, rejected, open, or another customer's
    expect(r.body.items[0]).toMatchObject({ volunteer_name: "Walt Other", minutes: 60, source: "app", location_check: "outside", distance_m: 5000, flags: ["outside_geofence"] });
    expect(r.body.open_now).toBe(1);
    expect(JSON.stringify(r.body)).not.toContain("walt internal");
  });

  it("verifying stamps the signed-in account, not anything in the body, and only then do the hours count", async () => {
    const before = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") })));
    expect(before.body.totals.all.verified).toBe(180); // W-VER only
    expect(before.body.totals.all.pending).toBe(60);  // W-PEND: pending, not verified

    const r = await json(await reviewRoute(req("/api/volunteer/staff/shifts/review", { staff: "tok-coord", body: { ids: ["W-PEND"], action: "verify", verified_by: "STAFF-ADMIN", staffId: "X" } })));
    expect(r.body).toMatchObject({ ok: true, reviewed: ["W-PEND"], skipped: [] });
    const row = shifts().find((s) => s.id === "W-PEND")!;
    expect(row).toMatchObject({ verified: true, verified_by: "STAFF-COORD" });
    expect(row.verified_at).toBeTruthy();

    const after = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") })));
    expect(after.body.totals.all).toMatchObject({ verified: 240, pending: 0 });
  });

  it("rejecting stamps who and when, keeps the note for the volunteer, and the hours never count", async () => {
    await reviewRoute(req("/api/volunteer/staff/shifts/review", { staff: "tok-admin", body: { ids: ["W-PEND"], action: "reject", note: "Not on the schedule" } }));
    const row = shifts().find((s) => s.id === "W-PEND")!;
    expect(row).toMatchObject({ verified: false, rejected_by: "STAFF-ADMIN", review_note: "Not on the schedule" });
    const mine = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") })));
    expect(mine.body.totals.all).toMatchObject({ verified: 180, pending: 0 });
    expect(mine.body.recent.find((s: { id: string }) => s.id === "W-PEND")).toMatchObject({ status: "rejected", review_note: "Not on the schedule" });
  });

  it("bulk review changes only eligible shifts and reports the rest as skipped", async () => {
    const r = await json(await reviewRoute(req("/api/volunteer/staff/shifts/review", { staff: "tok-admin", body: { ids: ["W-PEND", "W-VER", "W-REJ", "W-OPEN", "O-PEND", "nope"], action: "verify" } })));
    expect(r.body.reviewed).toEqual(["W-PEND"]);
    expect(r.body.skipped.sort()).toEqual(["O-PEND", "W-OPEN", "W-REJ", "W-VER", "nope"].sort());
    expect(shifts().find((s) => s.id === "W-OPEN")!.verified).toBe(false);   // open: can't be verified
    expect(shifts().find((s) => s.id === "W-REJ")!.verified).toBe(false);    // rejected stays rejected
    expect(shifts().find((s) => s.id === "O-PEND")!.verified).toBe(false);   // another customer's
    expect(shifts().find((s) => s.id === "W-VER")!.verified_by).toBe("STAFF-ADMIN"); // not re-stamped
  });

  it("malformed review requests are refused", async () => {
    for (const body of [{}, { ids: [], action: "verify" }, { ids: ["W-PEND"], action: "approve" }, { ids: "W-PEND", action: "verify" }, { ids: ["W PEND;"], action: "verify" }, { ids: Array(201).fill("a"), action: "verify" }]) {
      expect((await reviewRoute(req("/api/volunteer/staff/shifts/review", { staff: "tok-admin", body }))).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    expect(shifts().find((s) => s.id === "W-PEND")!.verified).toBe(false);
  });
});
