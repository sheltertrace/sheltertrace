// 20261208120000_volunteer_hours_audit.sql, on top of the foundation and the
// first hours migration, in PGlite (real Postgres). The database itself must
// record every staff edit and deletion — not only the app — and the record
// must be append-only and enough to put a deleted shift back.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { newDb } from "./helpers/pg";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (f: string) => readFileSync(path.resolve(__dirname, "..", f), "utf8");
const FOUNDATION = read("supabase/migrations/20260928140000_volunteer_foundation.sql");
const HOURS = read("supabase/migrations/20261207120000_volunteer_hours.sql");
const AUDIT = read("supabase/migrations/20261208120000_volunteer_hours_audit.sql");
const VERIFY = read("supabase/verify/20261208120000_volunteer_hours_audit_verify.sql");
const MCAS = "cdd3410d-f112-4be8-acb6-15b1e103815d";
const OTHER = "11111111-1111-1111-1111-111111111111";

let db: PGlite;

type Audit = { shift_id: string; action: string; changed_by: string | null; changed_by_username: string | null; changed_by_role: string | null; db_role: string; reason: string | null; old_values: Record<string, unknown>; new_values: Record<string, unknown> | null };
const audit = async () => (await db.query<Audit>(`SELECT * FROM volunteer_shift_audit ORDER BY id`)).rows;
const one = async <T>(sql: string) => (await db.query<T>(sql)).rows[0];
const fails = async (sql: string) => {
  try { await db.exec(sql); } catch (e) { return String((e as Error).message); }
  throw new Error("expected the statement to fail: " + sql);
};

const SH = {
  closed: "aaaaaaaa-0000-0000-0000-000000000001",
  open: "aaaaaaaa-0000-0000-0000-000000000002",
  verified: "aaaaaaaa-0000-0000-0000-000000000003",
  rejected: "aaaaaaaa-0000-0000-0000-000000000004",
  other: "aaaaaaaa-0000-0000-0000-000000000005",
};

async function fresh(applyAudit = true) {
  await db.exec(`
    DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    CREATE TABLE platform_customers (id uuid PRIMARY KEY, account_name text NOT NULL, account_type text NOT NULL DEFAULT 'shelter');
    CREATE TABLE staff_accounts (id text PRIMARY KEY, username text, role text, active boolean DEFAULT true, platform_customer_id uuid);
    CREATE TABLE animals (id text PRIMARY KEY, name text, updated_at timestamptz DEFAULT now());
    CREATE TABLE volunteer_sessions (id text PRIMARY KEY);
    INSERT INTO platform_customers VALUES ('${MCAS}', 'Morgan County Animal Services', 'shelter'), ('${OTHER}', 'Other', 'shelter');
    INSERT INTO staff_accounts (id, username, role, active) VALUES
      ('A1', 'admin', 'Administrator', true), ('C1', 'coord', 'Auxiliary Officer / Volunteer Coordinator', true), ('X1', 'gone', 'Administrator', false);
  `);
  await db.exec(FOUNDATION);
  await db.exec(HOURS);
  await db.exec(`
    INSERT INTO volunteers (id, platform_customer_id, email, first_name, last_name, status) VALUES
      ('V1', '${MCAS}', 'v1@example.com', 'Vera', 'One', 'active'), ('V9', '${OTHER}', 'v9@example.com', 'Olga', 'Other', 'active');
    INSERT INTO volunteer_shifts (id, volunteer_id, platform_customer_id, clock_in, clock_out, location_check) VALUES
      ('${SH.closed}', 'V1', '${MCAS}', now() - interval '5 h', now() - interval '3 h', 'outside'),
      ('${SH.other}', 'V9', '${OTHER}', now() - interval '5 h', now() - interval '4 h', 'inside');
    INSERT INTO volunteer_shifts (id, volunteer_id, platform_customer_id, clock_in, clock_out, verified, verified_by, verified_at) VALUES
      ('${SH.verified}', 'V1', '${MCAS}', now() - interval '30 h', now() - interval '28 h', true, 'A1', now() - interval '20 h');
    INSERT INTO volunteer_shifts (id, volunteer_id, platform_customer_id, clock_in, clock_out, rejected_by, rejected_at, review_note) VALUES
      ('${SH.rejected}', 'V1', '${MCAS}', now() - interval '50 h', now() - interval '49 h', 'C1', now() - interval '40 h', 'not scheduled');
    INSERT INTO volunteer_shifts (id, volunteer_id, platform_customer_id, clock_in) VALUES
      ('${SH.open}', 'V1', '${MCAS}', now() - interval '1 h');
  `);
  if (applyAudit) await db.exec(AUDIT);
}

const edit = (shift: string, staff: string, inSql: string, outSql: string, setNote = false, note: string | null = null, customer = MCAS) =>
  db.query(`SELECT * FROM volunteer_shift_staff_edit('${customer}', '${shift}', '${staff}', ${inSql}, ${outSql}, ${setNote}, ${note === null ? "NULL" : `'${note}'`})`);
const del = (shift: string, staff: string, reason: string | null, customer = MCAS) =>
  db.query(`SELECT * FROM volunteer_shift_staff_delete('${customer}', '${shift}', '${staff}', ${reason === null ? "NULL" : `'${reason}'`})`);

beforeAll(async () => {
  db = await newDb();
  await db.exec(`CREATE ROLE service_role NOLOGIN;`);
});

describe("applied", () => {
  beforeEach(async () => { await fresh(); });

  it("the verification query is all true", async () => {
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY)).rows;
    expect(rows.length).toBeGreaterThanOrEqual(18);
    expect(rows.filter((r) => !r.ok).map((r) => r.object)).toEqual([]);
    expect(rows.find((r) => r.object.startsWith("rejected shifts removed"))!.object).toMatch(/: 1$/);
  });

  it("a staff edit of the times records who, when, and the old and new values", async () => {
    const before = await one<{ clock_in: string; clock_out: string }>(`SELECT clock_in::text, clock_out::text FROM volunteer_shifts WHERE id = '${SH.closed}'`);
    const r = await edit(SH.closed, "C1", "NULL", "now() - interval '2 h'");
    expect(r.rows).toHaveLength(1);
    const [a] = await audit().then((rows) => rows.filter((x) => x.action === "edit"));
    expect(a).toMatchObject({ shift_id: SH.closed, action: "edit", changed_by: "C1", changed_by_username: "coord", changed_by_role: "Auxiliary Officer / Volunteer Coordinator", reason: null });
    expect(Object.keys(a.old_values).sort()).toEqual(["clock_out", "duration_minutes"]);
    expect(new Date(a.old_values.clock_out as string).getTime()).toBe(new Date(before.clock_out).getTime());
    expect(a.old_values.duration_minutes).toBe(120);
    expect(a.new_values!.duration_minutes).toBe(180);
  });

  it("a note added or changed is recorded too", async () => {
    await edit(SH.closed, "A1", "NULL", "NULL", true, "Walked dogs off-site with permission");
    await edit(SH.closed, "A1", "NULL", "NULL", true, "Off-site with permission (Sat event)");
    const edits = (await audit()).filter((x) => x.action === "edit");
    expect(edits.map((e) => [e.old_values.notes, e.new_values!.notes])).toEqual([
      [null, "Walked dogs off-site with permission"],
      ["Walked dogs off-site with permission", "Off-site with permission (Sat event)"],
    ]);
  });

  it("a change that changes nothing leaves no record", async () => {
    const n = (await audit()).length;
    await edit(SH.closed, "A1", "NULL", "NULL");
    expect((await audit()).length).toBe(n);
  });

  it("a deletion keeps the whole row, and the shift can be put back from it", async () => {
    const original = await one<Record<string, unknown>>(`SELECT * FROM volunteer_shifts WHERE id = '${SH.closed}'`);
    const r = await del(SH.closed, "A1", "Duplicate of the kiosk entry");
    expect(r.rows).toHaveLength(1);
    expect(await one<{ n: number }>(`SELECT count(*)::int AS n FROM volunteer_shifts WHERE id = '${SH.closed}'`)).toEqual({ n: 0 });
    const d = (await audit()).find((x) => x.action === "delete" && x.shift_id === SH.closed)!;
    expect(d).toMatchObject({ changed_by: "A1", changed_by_username: "admin", reason: "Duplicate of the kiosk entry", new_values: null });

    // Restore: every stored column except the generated duration.
    await db.exec(`
      INSERT INTO volunteer_shifts (id, volunteer_id, platform_customer_id, clock_in, clock_out, source, verified, verified_by, verified_at,
        clock_in_lat, clock_in_lng, notes, created_at, location_check, clock_in_accuracy_m, clock_in_distance_m, auto_closed, auto_closed_at,
        rejected_by, rejected_at, review_note)
      SELECT r.id, r.volunteer_id, r.platform_customer_id, r.clock_in, r.clock_out, r.source, r.verified, r.verified_by, r.verified_at,
        r.clock_in_lat, r.clock_in_lng, r.notes, r.created_at, r.location_check, r.clock_in_accuracy_m, r.clock_in_distance_m, r.auto_closed, r.auto_closed_at,
        r.rejected_by, r.rejected_at, r.review_note
        FROM volunteer_shift_audit a, jsonb_populate_record(NULL::volunteer_shifts, a.old_values) r
       WHERE a.action = 'delete' AND a.shift_id = '${SH.closed}'`);
    expect(await one(`SELECT * FROM volunteer_shifts WHERE id = '${SH.closed}'`)).toEqual(original);
  });

  it("changes made outside the app are recorded too, without a staff account but with the database role", async () => {
    await db.exec(`UPDATE volunteer_shifts SET clock_in = clock_in - interval '1 h' WHERE id = '${SH.closed}'`);
    await db.exec(`DELETE FROM volunteer_shifts WHERE id = '${SH.verified}'`);
    const rows = (await audit()).filter((x) => x.shift_id === SH.closed || x.shift_id === SH.verified);
    expect(rows.map((r) => [r.action, r.changed_by, r.db_role])).toEqual([["edit", null, "postgres"], ["delete", null, "postgres"]]);
  });

  it("through the API role (service_role) the record names both the staff account and the database role", async () => {
    await db.exec("SET ROLE service_role");
    try { await edit(SH.closed, "A1", "NULL", "now() - interval '2 h'"); } finally { await db.exec("RESET ROLE"); }
    expect((await audit()).find((x) => x.action === "edit")).toMatchObject({ changed_by: "A1", db_role: "service_role" });
  });

  it("a volunteer clocking out, or the app auto-closing, finishes a shift and is not an edit", async () => {
    const n = (await audit()).length;
    await db.exec(`UPDATE volunteer_shifts SET clock_out = now() WHERE id = '${SH.open}'`);
    await db.exec(`INSERT INTO volunteer_shifts (volunteer_id, platform_customer_id, clock_in) VALUES ('V1', '${MCAS}', now() - interval '10 h')`);
    await db.exec(`UPDATE volunteer_shifts SET clock_out = clock_in + interval '8 h', auto_closed = true, auto_closed_at = now() WHERE clock_out IS NULL`);
    expect((await audit()).length).toBe(n);
    // But changing an already finished shift, even just its clock-out, is.
    await db.exec(`UPDATE volunteer_shifts SET clock_out = clock_out - interval '1 min' WHERE id = '${SH.open}'`);
    expect((await audit()).length).toBe(n + 1);
  });

  it("staff closing someone's open shift is recorded (it names the staff account)", async () => {
    await edit(SH.open, "C1", "NULL", "now()");
    expect((await audit()).find((x) => x.shift_id === SH.open)).toMatchObject({ action: "edit", changed_by: "C1" });
  });

  it("the audit trail is append-only: no update, delete or truncate, even for the table owner", async () => {
    await edit(SH.closed, "A1", "NULL", "now() - interval '2 h'");
    expect(await fails(`UPDATE volunteer_shift_audit SET changed_by = 'C1'`)).toMatch(/append-only/);
    expect(await fails(`DELETE FROM volunteer_shift_audit`)).toMatch(/append-only/);
    expect(await fails(`TRUNCATE volunteer_shift_audit`)).toMatch(/append-only/);
  });

  it("the app's role can read the audit trail but not write it; anon and authenticated cannot touch it", async () => {
    await db.exec("SET ROLE service_role");
    try {
      await db.query(`SELECT * FROM volunteer_shift_audit`);
      expect(await fails(`INSERT INTO volunteer_shift_audit (shift_id, volunteer_id, platform_customer_id, action, db_role, old_values) VALUES ('${SH.closed}', 'V1', '${MCAS}', 'delete', 'x', '{}')`)).toMatch(/permission denied/);
      expect(await fails(`UPDATE volunteer_shift_audit SET reason = 'x'`)).toMatch(/permission denied|append-only/);
    } finally { await db.exec("RESET ROLE"); }
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        expect(await fails(`SELECT * FROM volunteer_shift_audit`)).toMatch(/permission denied/);
        expect(await fails(`SELECT volunteer_shift_staff_edit('${MCAS}', '${SH.closed}', 'A1', NULL, now(), false, NULL)`)).toMatch(/permission denied/);
        expect(await fails(`SELECT volunteer_shift_staff_delete('${MCAS}', '${SH.closed}', 'A1', NULL)`)).toMatch(/permission denied/);
      } finally { await db.exec("RESET ROLE"); }
    }
  });

  it("the staff functions refuse an unknown or inactive account, a future time, and another customer's shift", async () => {
    const n = (await audit()).length;
    await expect(edit(SH.closed, "NOBODY", "NULL", "now() - interval '2 h'")).rejects.toThrow(/unknown or inactive staff/);
    await expect(edit(SH.closed, "X1", "NULL", "now() - interval '2 h'")).rejects.toThrow(/unknown or inactive staff/);
    await expect(del(SH.closed, "X1", null)).rejects.toThrow(/unknown or inactive staff/);
    await expect(edit(SH.closed, "A1", "NULL", "now() + interval '1 h'")).rejects.toThrow(/future/);
    expect((await edit(SH.other, "A1", "NULL", "now() - interval '2 h'")).rows).toHaveLength(0);
    expect((await del(SH.other, "A1", null)).rows).toHaveLength(0);
    expect((await audit()).length).toBe(n);
    expect(await one(`SELECT count(*)::int AS n FROM volunteer_shifts WHERE id = '${SH.other}'`)).toEqual({ n: 1 });
  });

  it("a clock-out before the clock-in is still refused", async () => {
    await expect(edit(SH.closed, "A1", "now() - interval '1 h'", "now() - interval '2 h'")).rejects.toThrow(/out_after_in/);
  });

  it("a previously verified shift is no longer frozen: staff can correct it, and it is recorded", async () => {
    await edit(SH.verified, "A1", "NULL", "now() - interval '27 h'");
    expect((await audit()).find((x) => x.shift_id === SH.verified)).toMatchObject({ action: "edit", changed_by: "A1" });
  });

  it("the rejected shift was removed, recorded as deleted by the account that rejected it, with the reason", async () => {
    expect(await one(`SELECT count(*)::int AS n FROM volunteer_shifts WHERE id = '${SH.rejected}'`)).toEqual({ n: 0 });
    const d = (await audit()).find((x) => x.shift_id === SH.rejected)!;
    expect(d).toMatchObject({ action: "delete", changed_by: "C1", changed_by_username: "coord" });
    expect(d.reason).toMatch(/^Rejected by staff on \d{4}-\d{2}-\d{2} under the old review step: not scheduled\. Removed by migration 20261208120000/);
    expect(d.old_values).toMatchObject({ id: SH.rejected, review_note: "not scheduled" });
  });

  it("refuses to run twice, changing nothing", async () => {
    expect(await fails(AUDIT)).toMatch(/freeze_reviewed not found|already/);
    await db.exec("ROLLBACK").catch(() => {});
  });
});

describe("not applied", () => {
  it("rolls back entirely if anything fails (here: service_role can't be found)", async () => {
    await fresh(false);
    const broken = AUDIT.replace("WHERE rolname = 'service_role'", "WHERE rolname = 'no_such_role'");
    expect(await fails(broken)).toMatch(/service_role not found/);
    await db.exec("ROLLBACK").catch(() => {});
    expect(await one(`SELECT to_regclass('public.volunteer_shift_audit') IS NULL AS gone`)).toEqual({ gone: true });
    expect(await one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'volunteer_shifts_freeze_reviewed'`)).toEqual({ n: 1 });
  });
});
