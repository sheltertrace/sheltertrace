// /api/volunteer/shifts* and /api/volunteer/staff/shifts*, against the
// in-memory fake. Covers: a volunteer sees only their own shifts and can act
// only on their own (start and end a shift, never change its hours); hours
// count when logged; one open shift; location flags; auto-close on read/write;
// the staff hours list, edit and delete: role gate, staff id from the session,
// and an audit record for every change.
//
// The fake's rpc handlers do what the SQL functions do, including the audit
// row the trigger writes. The SQL itself (trigger, append-only table, grants)
// is exercised for real in volunteerHoursAudit.test.ts.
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
import { GET as listRoute } from "../app/api/volunteer/staff/shifts/route";
import { POST as editRoute } from "../app/api/volunteer/staff/shifts/edit/route";
import { POST as deleteRoute } from "../app/api/volunteer/staff/shifts/delete/route";
import { GET as historyRoute } from "../app/api/volunteer/staff/shifts/history/route";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { GET as portalGet, POST as portalPost } from "../app/api/volunteer/staff/portal/route";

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
  const session = (id: string, vid: string, token: string) => ({ id, volunteer_id: vid, token_hash: createHash("sha256").update(token).digest("hex"), expires_at: new Date(Date.now() + HOUR).toISOString(), created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), revoked_at: null });
  fake.seed("volunteer_login_sessions", [session("S-1", "V-1", "vera-token"), session("S-2", "V-2", "walt-token"), session("S-3", "V-3", "ina-token")]);
  // Walt's history: three closed shifts (one at the shelter, one outside the geofence, one without a location, with a staff note) and an open shift.
  fake.seed("volunteer_shifts", [
    { id: "W-IN", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(30), clock_out: ago(27), source: "app", auto_closed: false, location_check: "inside", clock_in_lat: 33.5951, clock_in_lng: -83.4679, notes: null },
    { id: "W-OUT", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(10), clock_out: ago(9), source: "app", auto_closed: false, location_check: "outside", clock_in_distance_m: 5000, notes: null },
    { id: "W-NOLOC", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(50), clock_out: ago(49), source: "app", auto_closed: false, location_check: "denied", notes: "Walt was not scheduled" },
    { id: "W-OPEN", volunteer_id: "V-2", platform_customer_id: MCAS, clock_in: ago(1), clock_out: null, source: "app", auto_closed: false, location_check: "inside" },
    { id: "O-1", volunteer_id: "V-9", platform_customer_id: OTHER, clock_in: ago(5), clock_out: ago(4), source: "app", auto_closed: false, location_check: "inside" },
  ]);
  fake.seed("staff_accounts", [
    { id: "STAFF-ADMIN", username: "admin.one", role: "Administrator", active: true },
    { id: "STAFF-COORD", username: "coord.one", role: "Auxiliary Officer / Volunteer Coordinator", active: true },
  ]);
  fake.seed("volunteer_shift_audit", []);
  installShiftFunctions(fake);
}

/** What volunteer_shift_staff_edit / _delete and the volunteer_shifts_audit trigger do, on the fake's tables. */
function installShiftFunctions(db: FakeSupabase) {
  const actor = (id: unknown) => db.rows("staff_accounts").find((s) => s.id === id && s.active === true);
  const denied = { data: null, error: { message: "unknown or inactive staff account", code: "42501" } };
  const audit = (row: Record<string, unknown>, staff: Record<string, unknown>, action: "edit" | "delete", reason: string | null, oldV: Record<string, unknown>, newV: Record<string, unknown> | null) =>
    db.rows("volunteer_shift_audit").push({
      id: db.rows("volunteer_shift_audit").length + 1, shift_id: row.id, volunteer_id: row.volunteer_id, platform_customer_id: row.platform_customer_id,
      action, changed_at: new Date().toISOString(), changed_by: staff.id, changed_by_username: staff.username, changed_by_role: staff.role,
      db_role: "service_role", reason, old_values: oldV, new_values: newV,
    });
  db.rpcs.set("volunteer_shift_staff_edit", (a) => {
    const staff = actor(a.p_staff_id);
    if (!staff) return denied;
    const row = db.rows("volunteer_shifts").find((s) => s.id === a.p_shift_id && s.platform_customer_id === a.p_customer_id);
    if (!row) return { data: [] };
    const next: Record<string, unknown> = {
      clock_in: a.p_clock_in ?? row.clock_in,
      clock_out: a.p_clock_out ?? row.clock_out,
      notes: a.p_set_note ? (typeof a.p_note === "string" && a.p_note.trim() ? a.p_note.trim() : null) : row.notes ?? null,
    };
    const changed = Object.keys(next).filter((k) => (row[k] ?? null) !== next[k]);
    if (changed.length) {
      audit(row, staff, "edit", null, Object.fromEntries(changed.map((k) => [k, row[k] ?? null])), Object.fromEntries(changed.map((k) => [k, next[k]])));
      Object.assign(row, next);
    }
    return { data: [row] };
  });
  db.rpcs.set("volunteer_shift_staff_delete", (a) => {
    const staff = actor(a.p_staff_id);
    if (!staff) return denied;
    const rows = db.rows("volunteer_shifts");
    const i = rows.findIndex((s) => s.id === a.p_shift_id && s.platform_customer_id === a.p_customer_id);
    if (i < 0) return { data: [] };
    const [row] = rows.splice(i, 1);
    audit(row, staff, "delete", (a.p_reason as string | null) ?? null, { ...row }, null);
    return { data: [row] };
  });
}

const auditRows = () => fake.rows("volunteer_shift_audit");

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
    for (const leak of ["W-IN", "W-OUT", "W-NOLOC", "W-OPEN", "O-1", "Walt", "Other", "walt@example.com", "555-0202", "Walt was not scheduled", "V-2", "Olga"]) {
      expect(text, leak).not.toContain(leak);
    }
    expect(r.body.open).toBeNull();
    expect(r.body.recent).toEqual([]);
    expect(r.body.totals).toEqual({ week: 0, month: 0, year: 0, all: 0 });
  });

  it("My Hours carries no staff ids, coordinates or staff notes even for their own shifts, nor who edited them", async () => {
    fake.rows("volunteer_shifts").push({ id: "V1-A", volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(5), clock_out: ago(4), source: "app", auto_closed: false, location_check: "inside", clock_in_lat: 33.5, clock_in_lng: -83.4, notes: "seen leaving early" });
    await editRoute(req("/api/volunteer/staff/shifts/edit", { staff: "tok-admin", body: { id: "V1-A", clock_out: ago(4.5) } }));
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })));
    const text = JSON.stringify(r.body);
    for (const leak of ["STAFF-ADMIN", "admin.one", "Administrator", "changed_by", "clock_in_lat", "33.5", "-83.4", "vera internal", "staff_notes", "seen leaving early", "notes"]) expect(text, leak).not.toContain(leak);
    expect(r.body.recent[0]).toMatchObject({ id: "V1-A", edited: true, minutes: 30 });
  });

  it("a note-only staff edit is not shown to the volunteer as a change to their hours", async () => {
    fake.rows("volunteer_shifts").push({ id: "V1-B", volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(5), clock_out: ago(4), source: "app", auto_closed: false, location_check: "inside", notes: null });
    await editRoute(req("/api/volunteer/staff/shifts/edit", { staff: "tok-admin", body: { id: "V1-B", note: "fine" } }));
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })));
    expect(r.body.recent[0]).toMatchObject({ id: "V1-B", edited: false });
  });

  it("hours count as logged, flags or not: Walt's total is every closed shift", async () => {
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") })));
    expect(r.body.totals.all).toBe(180 + 60 + 60); // W-IN (inside), W-OUT (outside geofence), W-NOLOC (no location); W-OPEN not yet
    expect(JSON.stringify(r.body)).not.toMatch(/pending|verified|rejected/i);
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
  it("at the shelter: source app, coordinates and distance stored, the shift open", async () => {
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ ok: true, already_open: false, location_check: "inside", radius_m: 200 });
    expect(r.body.shift.clock_out ?? null).toBeNull(); // the fake omits unset columns; Postgres returns null
    const row = shifts().find((s) => s.id === r.body.shift.id)!;
    expect(row).toMatchObject({ source: "app", location_check: "inside", clock_in_lat: SHELTER.lat + 0.0005, clock_in_accuracy_m: 15 });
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
            fake.rows("volunteer_shifts").push({ id: "RACE", volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(0), clock_out: null, source: "app", location_check: "inside" });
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
  it("closes the shift and the hours count at once; a retried tap reports already closed", async () => {
    const opened = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    const out = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: opened.body.shift.id } })));
    expect(out.status).toBe(200);
    expect(out.body.outcome).toBe("clocked_out");
    expect(out.body.shift.clock_out).toBeTruthy();
    const again = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: opened.body.shift.id } })));
    expect(again.body.outcome).toBe("already_closed");
  });
});

describe("a volunteer cannot change their own hours", () => {
  it("clock-out uses the server's time: a clock_in / clock_out / minutes in the body is ignored", async () => {
    const opened = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: { ...at("shelter"), clock_in: ago(40) } })));
    const row = shifts().find((s) => s.id === opened.body.shift.id)!;
    const nearNow = (iso: unknown) => Math.abs(Date.now() - new Date(iso as string).getTime()) < 60_000;
    expect(nearNow(row.clock_in)).toBe(true);
    for (const claimed of [new Date(Date.now() + 3 * HOUR).toISOString(), ago(-10), ago(0.5)]) {
      row.clock_out = null; row.auto_closed = false;
      await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("vera"), body: { shift_id: row.id, clock_out: claimed, clock_in: ago(40), minutes: 9999 } }));
      expect(nearNow(row.clock_out), `claimed ${claimed}`).toBe(true);
      expect(nearNow(row.clock_in)).toBe(true);
    }
  });

  it("clocking out of a closed shift again does not move its clock-out", async () => {
    const before = shifts().find((s) => s.id === "W-OUT")!.clock_out;
    await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("walt"), body: { shift_id: "W-OUT" } }));
    expect(shifts().find((s) => s.id === "W-OUT")!.clock_out).toBe(before);
  });

  it("a volunteer session gets 401 from the staff list, edit, delete and history routes; nothing changes, nothing is audited", async () => {
    const before = JSON.stringify(shifts());
    for (const cookie of [vCookie("walt"), vCookie("vera")]) {
      expect((await listRoute(req("/api/volunteer/staff/shifts", { cookie }))).status).toBe(401);
      expect((await editRoute(req("/api/volunteer/staff/shifts/edit", { cookie, body: { id: "W-OUT", clock_out: ago(1) } }))).status).toBe(401);
      expect((await deleteRoute(req("/api/volunteer/staff/shifts/delete", { cookie, body: { id: "W-OUT" } }))).status).toBe(401);
      expect((await historyRoute(req("/api/volunteer/staff/shifts/history?id=W-OUT", { cookie }))).status).toBe(401);
    }
    expect(JSON.stringify(shifts())).toBe(before);
    expect(auditRows()).toHaveLength(0);
    expect(fake.rpcCalls).toHaveLength(0);
  });

  it("there is no volunteer route that edits or deletes a shift", () => {
    const dir = join(process.cwd(), "app", "api", "volunteer", "shifts");
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    const routes = walk(dir).map((f) => f.slice(dir.length).replace(/\\/g, "/")).sort();
    expect(routes).toEqual(["/clock-in/route.ts", "/clock-out/route.ts", "/route.ts"]);
    for (const f of walk(dir)) expect(readFileSync(f, "utf8"), f).not.toMatch(/staff_edit|staff_delete|\.delete\(/);
  });
});

describe("auto-close: on the next read or write, flagged for staff", () => {
  const openFor = (h: number) => fake.rows("volunteer_shifts").push({ id: `V1-OPEN-${h}`, volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: ago(h), clock_out: null, source: "app", auto_closed: false, location_check: "inside" });

  it("reading My Hours closes a 9-hour-old shift at clock-in + 8 h, marked auto-closed, counted, not audited", async () => {
    openFor(9);
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") })));
    const row = shifts().find((s) => s.id === "V1-OPEN-9")!;
    expect(new Date(row.clock_out as string).getTime() - new Date(row.clock_in as string).getTime()).toBe(8 * HOUR);
    expect(row.auto_closed).toBe(true);
    expect(row.auto_closed_at).toBeTruthy();
    expect(r.body.open).toBeNull();
    expect(r.body.auto_closed_now).toHaveLength(1);
    expect(r.body.recent[0]).toMatchObject({ id: "V1-OPEN-9", auto_closed: true, minutes: 480, edited: false });
    expect(r.body.totals.all).toBe(480);
    expect(auditRows()).toHaveLength(0);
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

  it("the staff hours list also auto-closes, and shows the flag", async () => {
    openFor(9);
    const r = await json(await listRoute(req("/api/volunteer/staff/shifts", { staff: "tok-admin" })));
    const item = r.body.items.find((i: { id: string }) => i.id === "V1-OPEN-9");
    expect(item).toMatchObject({ auto_closed: true, minutes: 480 });
    expect(item.flags).toContain("auto_closed");
  });
});

const NOT_ALLOWED = ["tok-officer", "tok-vettech", "tok-clinicadmin", "tok-volunteer-staff"];
const edit = (staff: string, body: unknown) => editRoute(req("/api/volunteer/staff/shifts/edit", { staff, body }));
const del = (staff: string, body: unknown) => deleteRoute(req("/api/volunteer/staff/shifts/delete", { staff, body }));

describe("staff hours list", () => {
  it("is refused without a staff session, and to every role but the two allowed", async () => {
    expect((await listRoute(req("/api/volunteer/staff/shifts"))).status).toBe(401);
    expect((await listRoute(req("/api/volunteer/staff/shifts", { staff: "tok-forged" }))).status).toBe(401);
    for (const t of NOT_ALLOWED) {
      expect((await listRoute(req("/api/volunteer/staff/shifts", { staff: t }))).status, t).toBe(403);
      expect((await historyRoute(req("/api/volunteer/staff/shifts/history?id=W-OUT", { staff: t }))).status, t).toBe(403);
    }
    expect((await listRoute(req("/api/volunteer/staff/shifts", { staff: "tok-admin" }))).status).toBe(200);
    expect((await listRoute(req("/api/volunteer/staff/shifts", { staff: "tok-coord" }))).status).toBe(200);
  });

  it("lists every shift of this customer, newest first, including open and flagged ones, with notes, flags and a total", async () => {
    const r = await json(await listRoute(req("/api/volunteer/staff/shifts", { staff: "tok-admin" })));
    expect(r.body.items.map((i: { id: string }) => i.id)).toEqual(["W-OPEN", "W-OUT", "W-IN", "W-NOLOC"]); // not O-1 (another customer's)
    const byId = Object.fromEntries(r.body.items.map((i: { id: string }) => [i.id, i]));
    expect(byId["W-OUT"]).toMatchObject({ volunteer_name: "Walt Other", minutes: 60, distance_m: 5000, flags: ["outside_geofence"], edits: 0 });
    expect(byId["W-NOLOC"]).toMatchObject({ flags: ["no_location"], note: "Walt was not scheduled" });
    expect(byId["W-IN"].flags).toEqual([]);
    expect(byId["W-OPEN"]).toMatchObject({ clock_out: null, minutes: null });
    expect(r.body.total_minutes).toBe(300);
    expect(r.body.volunteers.map((v: { name: string }) => v.name)).not.toContain("Olga Elsewhere");
    expect(JSON.stringify(r.body)).not.toContain("walt internal");
  });

  it("filters by volunteer and by date range (shelter dates, inclusive)", async () => {
    shifts().push({ id: "V1-OLD", volunteer_id: "V-1", platform_customer_id: MCAS, clock_in: "2026-03-02T14:00:00Z", clock_out: "2026-03-02T16:00:00Z", source: "app", auto_closed: false, location_check: "inside" });
    const vera = await json(await listRoute(req("/api/volunteer/staff/shifts?volunteer_id=V-1&from=2026-01-01", { staff: "tok-admin" })));
    expect(vera.body.items.map((i: { id: string }) => i.id)).toEqual(["V1-OLD"]);
    const march = await json(await listRoute(req("/api/volunteer/staff/shifts?from=2026-03-02&to=2026-03-02", { staff: "tok-admin" })));
    expect(march.body.items.map((i: { id: string }) => i.id)).toEqual(["V1-OLD"]);
    const before = await json(await listRoute(req("/api/volunteer/staff/shifts?from=2026-03-01&to=2026-03-01", { staff: "tok-admin" })));
    expect(before.body.items).toEqual([]);
    const walt = await json(await listRoute(req("/api/volunteer/staff/shifts?volunteer_id=V-2", { staff: "tok-admin" })));
    expect(walt.body.items).toHaveLength(4); // default range (last 30 days) excludes March
  });

  it("malformed filters are refused", async () => {
    for (const q of ["from=yesterday", "to=2026-13-01", "from=2026-12-07&to=2026-12-01", "volunteer_id=a;b", "from=1900-01-01&to=2026-12-01"]) {
      expect((await listRoute(req(`/api/volunteer/staff/shifts?${q}`, { staff: "tok-admin" }))).status, q).toBe(400);
    }
  });
});

describe("staff edit and delete: allowlisted roles only", () => {
  it("every role outside the allowlist gets 403 on edit and delete of anyone's shift; nothing changes, nothing is called", async () => {
    const before = JSON.stringify(shifts());
    for (const t of NOT_ALLOWED) {
      for (const id of ["W-OUT", "W-OPEN", "O-1"]) {
        expect((await edit(t, { id, clock_out: ago(0.5), note: "x" })).status, `${t} edit ${id}`).toBe(403);
        expect((await del(t, { id, reason: "x" })).status, `${t} delete ${id}`).toBe(403);
      }
    }
    expect((await edit("tok-forged", { id: "W-OUT", note: "x" })).status).toBe(401);
    expect((await del("tok-forged", { id: "W-OUT" })).status).toBe(401);
    expect(JSON.stringify(shifts())).toBe(before);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(auditRows()).toHaveLength(0);
  });

  it("both allowlisted roles can edit and delete", async () => {
    expect((await edit("tok-admin", { id: "W-OUT", note: "checked" })).status).toBe(200);
    expect((await edit("tok-coord", { id: "W-OUT", note: "checked again" })).status).toBe(200);
    expect((await del("tok-coord", { id: "W-IN" })).status).toBe(200);
    expect((await del("tok-admin", { id: "W-NOLOC" })).status).toBe(200);
  });
});

describe("staff edits are audited: who, when, old and new", () => {
  it("editing times records the signed-in account (not one from the body), when, and old and new values", async () => {
    const old = { ...shifts().find((s) => s.id === "W-OUT")! };
    const newIn = ago(9.5), newOut = ago(8.5);
    const t0 = Date.now();
    const r = await json(await edit("tok-coord", { id: "W-OUT", clock_in: newIn, clock_out: newOut, staff_id: "STAFF-ADMIN", p_staff_id: "STAFF-ADMIN", changed_by: "STAFF-ADMIN" }));
    expect(r.status).toBe(200);
    expect(r.body.item).toMatchObject({ id: "W-OUT", clock_in: new Date(newIn).toISOString(), minutes: 60, edits: 1 });
    expect(fake.rpcCalls.map((c) => [c.fn, c.args.p_staff_id])).toEqual([["volunteer_shift_staff_edit", "STAFF-COORD"]]);

    expect(auditRows()).toHaveLength(1);
    const a = auditRows()[0];
    expect(a).toMatchObject({ shift_id: "W-OUT", volunteer_id: "V-2", platform_customer_id: MCAS, action: "edit", changed_by: "STAFF-COORD", changed_by_username: "coord.one" });
    expect(new Date(a.changed_at as string).getTime()).toBeGreaterThanOrEqual(t0 - 1000);
    expect(a.old_values).toEqual({ clock_in: old.clock_in, clock_out: old.clock_out });
    expect(a.new_values).toEqual({ clock_in: new Date(newIn).toISOString(), clock_out: new Date(newOut).toISOString() });
  });

  it("adding, changing and clearing a note is recorded each time", async () => {
    await edit("tok-admin", { id: "W-IN", note: "  Covered the front desk  " });
    await edit("tok-admin", { id: "W-IN", note: "Covered intake" });
    await edit("tok-admin", { id: "W-IN", note: "" });
    expect(shifts().find((s) => s.id === "W-IN")!.notes).toBeNull();
    expect(auditRows().map((a) => [a.old_values, a.new_values])).toEqual([
      [{ notes: null }, { notes: "Covered the front desk" }],
      [{ notes: "Covered the front desk" }, { notes: "Covered intake" }],
      [{ notes: "Covered intake" }, { notes: null }],
    ]);
  });

  it("staff can close an open shift by setting its clock-out; that is audited too", async () => {
    const out = ago(0.5);
    expect((await edit("tok-admin", { id: "W-OPEN", clock_out: out })).status).toBe(200);
    expect(auditRows()[0]).toMatchObject({ action: "edit", old_values: { clock_out: null }, new_values: { clock_out: new Date(out).toISOString() } });
  });

  it("the history route shows the record, scoped to the customer", async () => {
    await edit("tok-admin", { id: "W-OUT", note: "ok" });
    const h = await json(await historyRoute(req("/api/volunteer/staff/shifts/history?id=W-OUT", { staff: "tok-coord" })));
    expect(h.body.history).toEqual([expect.objectContaining({ action: "edit", changed_by_username: "admin.one", old_values: { notes: null }, new_values: { notes: "ok" } })]);
    auditRows().push({ shift_id: "O-1", platform_customer_id: OTHER, action: "edit", changed_at: ago(0), old_values: {}, new_values: {} });
    expect((await json(await historyRoute(req("/api/volunteer/staff/shifts/history?id=O-1", { staff: "tok-admin" })))).body.history).toEqual([]);
    expect((await historyRoute(req("/api/volunteer/staff/shifts/history?id=a;b", { staff: "tok-admin" }))).status).toBe(400);
  });

  it("invalid times are refused before anything is written: future, out before in, over 24 h", async () => {
    const future = new Date(Date.now() + HOUR).toISOString();
    for (const body of [{ id: "W-OUT", clock_out: future }, { id: "W-OUT", clock_out: ago(11) }, { id: "W-OUT", clock_in: ago(40) }]) {
      const r = await json(await edit("tok-admin", body));
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.body.message).toBeTruthy();
    }
    expect(fake.rpcCalls).toHaveLength(0);
    expect(auditRows()).toHaveLength(0);
  });

  it("malformed edits are refused; another customer's shift is not found and unchanged", async () => {
    for (const body of [{}, { id: "W-OUT" }, { id: "a;b", note: "x" }, { id: "W-OUT", clock_in: "yesterday" }, { id: "W-OUT", note: 5 }, { id: "W-OUT", note: "x".repeat(1001) }, "{"]) {
      expect((await edit("tok-admin", body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    expect((await edit("tok-admin", { id: "O-1", note: "x" })).status).toBe(404);
    expect(shifts().find((s) => s.id === "O-1")!.notes).toBeUndefined();
    expect(auditRows()).toHaveLength(0);
  });

  it("a database error on edit is a 503, never a false success", async () => {
    fake.failing.set("rpc:volunteer_shift_staff_edit", "permission denied for function volunteer_shift_staff_edit");
    expect(await json(await edit("tok-admin", { id: "W-OUT", note: "x" }))).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
  });
});

describe("staff deletion is audited and recoverable", () => {
  it("deleting keeps the whole row, who, when and why; the hours stop counting", async () => {
    const original = { ...shifts().find((s) => s.id === "W-OUT")! };
    const r = await json(await del("tok-coord", { id: "W-OUT", reason: "Duplicate of a kiosk shift", staff_id: "STAFF-ADMIN" }));
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(shifts().find((s) => s.id === "W-OUT")).toBeUndefined();
    expect(fake.rpcCalls.map((c) => [c.fn, c.args.p_staff_id])).toEqual([["volunteer_shift_staff_delete", "STAFF-COORD"]]);

    expect(auditRows()).toHaveLength(1);
    expect(auditRows()[0]).toMatchObject({ shift_id: "W-OUT", action: "delete", changed_by: "STAFF-COORD", reason: "Duplicate of a kiosk shift", new_values: null });
    expect(auditRows()[0].old_values).toEqual(original); // recoverable from the record

    const walt = await json(await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") })));
    expect(walt.body.totals.all).toBe(180 + 60);
  });

  it("another customer's shift, or one that doesn't exist, is not found and nothing is recorded", async () => {
    expect((await del("tok-admin", { id: "O-1" })).status).toBe(404);
    expect((await del("tok-admin", { id: "nope" })).status).toBe(404);
    expect(shifts().find((s) => s.id === "O-1")).toBeTruthy();
    expect(auditRows()).toHaveLength(0);
  });

  it("a shift an animal activity refers to is 409, not a silent failure", async () => {
    fake.rpcs.set("volunteer_shift_staff_delete", () => ({ data: null, error: { message: "violates foreign key constraint", code: "23503" } }));
    expect(await json(await del("tok-admin", { id: "W-OUT" }))).toEqual({ status: 409, body: { ok: false, error: "in_use" } });
  });

  it("malformed deletions are refused; a database error is a 503", async () => {
    for (const body of [{}, { id: 5 }, { id: "W-OUT", reason: 7 }, "{"]) expect((await del("tok-admin", body)).status, JSON.stringify(body)).toBe(400);
    fake.failing.set("rpc:volunteer_shift_staff_delete", "boom");
    expect((await del("tok-admin", { id: "W-OUT" })).status).toBe(503);
    expect(shifts().find((s) => s.id === "W-OUT")).toBeTruthy();
  });
});

describe("staff code changes finished shifts only through the audited database functions", () => {
  const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  const body = (text: string, fn: string) => { const i = text.indexOf(`export async function ${fn}(`); expect(i, fn).toBeGreaterThan(-1); const j = text.indexOf("\nexport ", i + 1); return text.slice(i, j < 0 ? undefined : j); };

  it("the staff routes never touch a table directly", () => {
    for (const p of ["app/api/volunteer/staff/shifts/route.ts", "app/api/volunteer/staff/shifts/edit/route.ts", "app/api/volunteer/staff/shifts/delete/route.ts", "app/api/volunteer/staff/shifts/history/route.ts"]) {
      expect(src(p), p).not.toMatch(/\.from\(|\.update\(|\.delete\(|\.insert\(|\.rpc\(/);
    }
  });

  it("staff edit and delete use only the rpc; no shift is ever deleted directly; every direct update targets an open shift", () => {
    const lib = src("lib/volunteerShifts.ts");
    for (const fn of ["staffEditShift", "staffDeleteShift"]) expect(body(lib, fn), fn).not.toMatch(/\.update\(|\.delete\(|\.insert\(/);
    expect(body(lib, "staffEditShift")).toContain('rpc("volunteer_shift_staff_edit"');
    expect(body(lib, "staffDeleteShift")).toContain('rpc("volunteer_shift_staff_delete"');
    expect(lib).not.toMatch(/\.delete\(/);
    const updates = lib.split(".update(").slice(1).map((rest) => rest.slice(0, rest.indexOf(";")));
    expect(updates.length).toBeGreaterThan(0);
    for (const stmt of updates) expect(stmt, stmt.slice(0, 60)).toMatch(/\.is\("clock_out", null\)/);
  });
});

describe("status gates the portal routes", () => {
  it("an inactive volunteer can still read their own hours (proof of service)", async () => {
    shifts().push({ id: "I-1", volunteer_id: "V-3", platform_customer_id: MCAS, clock_in: ago(100), clock_out: ago(98), source: "app", auto_closed: false });
    const r = await json(await myShifts(req("/api/volunteer/shifts", { cookie: "v_session=ina-token" })));
    expect(r.status).toBe(200);
    expect(r.body.recent.map((s: { id: string }) => s.id)).toEqual(["I-1"]);
    expect(r.body.totals.all).toBe(120);
  });

  it("a pending volunteer cannot clock in", async () => {
    fake.rows("volunteers").find((v) => v.id === "V-1")!.status = "pending";
    const r = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(r).toMatchObject({ status: 403, body: { error: "not_active" } });
    expect(shifts().filter((s) => s.volunteer_id === "V-1")).toHaveLength(0);
  });

  it("a rejected volunteer has no access at all: every route is 401 and nothing is written", async () => {
    fake.rows("volunteers").find((v) => v.id === "V-2")!.status = "rejected";
    const before = JSON.stringify(shifts());
    expect((await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") }))).status).toBe(401);
    expect((await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("walt"), body: at("shelter") }))).status).toBe(401);
    expect((await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("walt"), body: { shift_id: "W-OPEN" } }))).status).toBe(401);
    expect(JSON.stringify(shifts())).toBe(before);
  });

  it("an inactive volunteer deactivated mid-shift can still clock out of their own open shift", async () => {
    fake.rows("volunteers").find((v) => v.id === "V-2")!.status = "inactive";
    const r = await json(await clockOutRoute(req("/api/volunteer/shifts/clock-out", { cookie: vCookie("walt"), body: { shift_id: "W-OPEN" } })));
    expect(r.status).toBe(200);
    expect(shifts().find((s) => s.id === "W-OPEN")!.clock_out).toBeTruthy();
  });
});

describe("staff: a volunteer's portal account from their record", () => {
  const portalReq = (o: { staff?: string; body?: unknown; person?: string }) =>
    req(o.body === undefined ? `/api/volunteer/staff/portal?person_id=${o.person ?? "P-VERA"}` : "/api/volunteer/staff/portal", { staff: o.staff, body: o.body });

  beforeEach(() => {
    fake.seed("people", [
      { id: "P-VERA", email: "Vera@Example.com", role: "Volunteer" },   // case differs from the volunteers row
      { id: "P-WALT", email: "walt@example.com", role: "Volunteer" },
      { id: "P-NOEMAIL", email: null, role: "Volunteer" },
      { id: "P-OLGA", email: "olga@example.com", role: "Volunteer" },  // a volunteer only in another customer
      { id: "P-WILD", email: "%@example.com", role: "Volunteer" },     // must not match by wildcard
    ]);
    // Vera is signed in on two devices.
    fake.rows("volunteer_login_sessions").push({ id: "S-1b", volunteer_id: "V-1", token_hash: createHash("sha256").update("vera-laptop").digest("hex"), expires_at: new Date(Date.now() + HOUR).toISOString(), created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), revoked_at: null });
  });

  it("is refused without a staff session, and to every role but the two allowed", async () => {
    expect((await portalGet(portalReq({}))).status).toBe(401);
    expect((await portalGet(req("/api/volunteer/staff/portal?person_id=P-VERA", { cookie: vCookie("vera") }))).status).toBe(401);
    for (const t of ["tok-officer", "tok-vettech", "tok-clinicadmin", "tok-volunteer-staff"]) {
      expect((await portalGet(portalReq({ staff: t }))).status, t).toBe(403);
      expect((await portalPost(portalReq({ staff: t, body: { person_id: "P-VERA", action: "sign_out_everywhere" } }))).status, t).toBe(403);
      expect((await portalPost(portalReq({ staff: t, body: { person_id: "P-VERA", action: "deactivate" } }))).status, t).toBe(403);
    }
    expect(fake.rows("volunteer_login_sessions").filter((s) => s.volunteer_id === "V-1" && !s.revoked_at)).toHaveLength(2);
    expect(fake.rows("volunteers").find((v) => v.id === "V-1")!.status).toBe("active");
  });

  it("shows the account's status and signed-in devices, matched by email in the staff account's customer", async () => {
    expect((await json(await portalGet(portalReq({ staff: "tok-coord" }))))).toMatchObject({ status: 200, body: { ok: true, account: { volunteer_id: "V-1", status: "active", signed_in_devices: 2 } } });
    expect((await json(await portalGet(portalReq({ staff: "tok-admin", person: "P-NOEMAIL" })))).body).toEqual({ ok: true, account: null, reason: "no_email" });
    expect((await json(await portalGet(portalReq({ staff: "tok-admin", person: "P-OLGA" })))).body).toEqual({ ok: true, account: null, reason: "no_account" });
    expect((await json(await portalGet(portalReq({ staff: "tok-admin", person: "P-WILD" })))).body).toEqual({ ok: true, account: null, reason: "no_account" });
    expect((await json(await portalGet(portalReq({ staff: "tok-admin", person: "P-NONE" })))).body).toEqual({ ok: true, account: null, reason: "no_person" });
  });

  it("sign out everywhere ends every one of that volunteer's sessions, and nobody else's", async () => {
    const r = await json(await portalPost(portalReq({ staff: "tok-admin", body: { person_id: "P-VERA", action: "sign_out_everywhere" } })));
    expect(r).toMatchObject({ status: 200, body: { ok: true, ended: 2, account: { signed_in_devices: 0, status: "active" } } });
    expect((await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") }))).status).toBe(401);
    expect((await myShifts(req("/api/volunteer/shifts", { cookie: "v_session=vera-laptop" }))).status).toBe(401);
    expect((await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("walt") }))).status).toBe(200);
  });

  it("deactivating on the record stops clock-in from the phone at once; hours stay readable; reactivating restores it", async () => {
    const d = await json(await portalPost(portalReq({ staff: "tok-coord", body: { person_id: "P-VERA", action: "deactivate" } })));
    expect(d).toMatchObject({ status: 200, body: { ok: true, account: { status: "inactive" } } });
    const refused = await json(await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") })));
    expect(refused).toMatchObject({ status: 403, body: { error: "not_active" } });
    expect(shifts().filter((s) => s.volunteer_id === "V-1")).toHaveLength(0);
    expect((await myShifts(req("/api/volunteer/shifts", { cookie: vCookie("vera") }))).status).toBe(200);

    await portalPost(portalReq({ staff: "tok-coord", body: { person_id: "P-VERA", action: "reactivate" } }));
    expect((await clockInRoute(req("/api/volunteer/shifts/clock-in", { cookie: vCookie("vera"), body: at("shelter") }))).status).toBe(201);
  });

  it("never changes a rejected account, nor another customer's volunteer", async () => {
    fake.rows("volunteers").find((v) => v.id === "V-2")!.status = "rejected";
    expect(await json(await portalPost(portalReq({ staff: "tok-admin", body: { person_id: "P-WALT", action: "reactivate" } })))).toEqual({ status: 409, body: { ok: false, reason: "rejected" } });
    expect(fake.rows("volunteers").find((v) => v.id === "V-2")!.status).toBe("rejected");
    expect((await portalPost(portalReq({ staff: "tok-admin", body: { person_id: "P-OLGA", action: "deactivate" } }))).status).toBe(404);
    expect(fake.rows("volunteers").find((v) => v.id === "V-9")!.status).toBe("active");
  });

  it("malformed requests are refused; a database failure is a 503", async () => {
    for (const body of [{}, { person_id: "P-VERA" }, { person_id: "P-VERA", action: "delete" }, { person_id: 5, action: "deactivate" }, "{"]) {
      expect((await portalPost(portalReq({ staff: "tok-admin", body }))).status, JSON.stringify(body)).toBe(400);
    }
    fake.failing.set("volunteer_login_sessions", "boom");
    expect((await portalPost(portalReq({ staff: "tok-admin", body: { person_id: "P-VERA", action: "sign_out_everywhere" } }))).status).toBe(503);
  });
});
