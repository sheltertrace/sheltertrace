// 20261207120000_volunteer_hours.sql against the foundation migration, in
// PGlite. The database itself must refuse an unverified-but-counted shift,
// a second open shift, and edits to a reviewed shift — not only the app.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { newDb } from "./helpers/pg";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (f: string) => readFileSync(path.resolve(__dirname, "..", f), "utf8");
const FOUNDATION = read("supabase/migrations/20260928140000_volunteer_foundation.sql");
const MIGRATION = read("supabase/migrations/20261207120000_volunteer_hours.sql");
const VERIFY = read("supabase/verify/20261207120000_volunteer_hours_verify.sql");
const MCAS = "cdd3410d-f112-4be8-acb6-15b1e103815d";

let db: PGlite;

async function fresh() {
  await db.exec(`
    DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    CREATE TABLE platform_customers (id uuid PRIMARY KEY, account_name text NOT NULL, account_type text NOT NULL DEFAULT 'shelter');
    CREATE TABLE staff_accounts (id text PRIMARY KEY, username text, role text, active boolean DEFAULT true, platform_customer_id uuid);
    CREATE TABLE animals (id text PRIMARY KEY, name text, updated_at timestamptz DEFAULT now());
    CREATE TABLE volunteer_sessions (id text PRIMARY KEY); -- the kiosk's table, must be left alone
    INSERT INTO platform_customers VALUES ('${MCAS}', 'Morgan County Animal Services', 'shelter');
    INSERT INTO staff_accounts (id, username, role) VALUES ('A1', 'admin', 'Administrator');
  `);
  await db.exec(FOUNDATION);
  await db.exec(`INSERT INTO volunteers (id, platform_customer_id, email, first_name, last_name, status) VALUES
    ('V1', '${MCAS}', 'v1@example.com', 'Vera', 'One', 'active'), ('V2', '${MCAS}', 'v2@example.com', 'Walt', 'Two', 'active')`);
}

const insertShift = (cols: string) => db.exec(`INSERT INTO volunteer_shifts (volunteer_id, platform_customer_id, ${cols.split("|")[0]}) VALUES ('V1', '${MCAS}', ${cols.split("|")[1]})`);
const fails = async (sql: string | Promise<unknown>) => {
  try { await (typeof sql === "string" ? db.exec(sql) : sql); } catch (e) { return String((e as Error).message); }
  throw new Error("expected the statement to fail");
};

beforeAll(async () => { db = await newDb(); });

describe("applied", () => {
  beforeEach(async () => { await fresh(); await db.exec(MIGRATION); });

  it("the verification query is all true except the geofence point, which waits for your UPDATE", async () => {
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY)).rows;
    expect(rows.length).toBeGreaterThanOrEqual(17);
    expect(rows.filter((r) => !r.ok).map((r) => r.object)).toEqual(["MCAS geofence point set (false until you run the geofence UPDATE)"]);
    expect(rows.find((r) => r.object.startsWith("MCAS volunteer_settings row"))!.object).toContain("radius 200 m, auto-close 8 h");
  });

  it("an unverified shift cannot carry a verification, and a verification needs who and when", async () => {
    expect(await fails(insertShift(`clock_in, clock_out, verified|now() - interval '2 h', now(), true`))).toMatch(/verified_is_stamped/);
    expect(await fails(insertShift(`clock_in, clock_out, verified, verified_by|now() - interval '2 h', now(), true, 'A1'`))).toMatch(/verified_is_stamped/);
    expect(await fails(insertShift(`clock_in, verified, verified_by, verified_at|now(), true, 'A1', now()`))).toMatch(/verified_is_stamped/); // still open
    expect(await fails(insertShift(`clock_in, clock_out, verified, verified_by, verified_at, rejected_by, rejected_at|now() - interval '1 h', now(), true, 'A1', now(), 'A1', now()`))).toMatch(/not_verified_and_rejected/);
    expect(await fails(insertShift(`clock_in, clock_out, rejected_at|now() - interval '1 h', now(), now()`))).toMatch(/rejection_is_stamped/);
    expect(await fails(insertShift(`clock_in, clock_out|now(), now() - interval '1 h'`))).toMatch(/out_after_in/);
    expect(await fails(insertShift(`clock_in, clock_out, auto_closed|now() - interval '9 h', now() - interval '1 h', true`))).toMatch(/auto_close_is_stamped/);
    expect(await fails(insertShift(`clock_in, location_check|now(), 'nearby'`))).toMatch(/location_check_values/);
    await insertShift(`clock_in, clock_out, verified, verified_by, verified_at|now() - interval '2 h', now(), true, 'A1', now()`);
  });

  it("a volunteer cannot have two open shifts", async () => {
    await insertShift(`clock_in|now()`);
    expect(await fails(insertShift(`clock_in|now()`))).toMatch(/volunteer_shifts_one_open/);
    await db.exec(`INSERT INTO volunteer_shifts (volunteer_id, platform_customer_id, clock_in) VALUES ('V2', '${MCAS}', now())`); // others unaffected
    await db.exec(`UPDATE volunteer_shifts SET clock_out = now() WHERE volunteer_id = 'V1'`);
    await insertShift(`clock_in|now()`); // a new shift once the last one is closed
  });

  it("auto-closing and verifying a pending shift work; a reviewed shift's times are then frozen", async () => {
    await insertShift(`clock_in|now() - interval '9 h'`);
    await db.exec(`UPDATE volunteer_shifts SET clock_out = clock_in + interval '8 h', auto_closed = true, auto_closed_at = now()`);
    await db.exec(`UPDATE volunteer_shifts SET verified = true, verified_by = 'A1', verified_at = now()`);
    expect(await fails(`UPDATE volunteer_shifts SET clock_out = clock_in + interval '2 h'`)).toMatch(/has been reviewed/);
    expect(await fails(`UPDATE volunteer_shifts SET clock_in = clock_in - interval '1 h'`)).toMatch(/has been reviewed/);
    expect(await fails(`UPDATE volunteer_shifts SET volunteer_id = 'V2'`)).toMatch(/has been reviewed/);
    // Banked hours cannot be un-banked or re-stamped.
    expect(await fails(`UPDATE volunteer_shifts SET verified = false, verified_by = NULL, verified_at = NULL`)).toMatch(/has been reviewed/);
    expect(await fails(`UPDATE volunteer_shifts SET verified = false, rejected_by = 'A1', rejected_at = now()`)).toMatch(/has been reviewed/);
    expect(await fails(`UPDATE volunteer_shifts SET verified_at = now() - interval '1 d'`)).toMatch(/has been reviewed/);
  });

  it("a rejected shift is final too: it cannot be verified afterwards or have its times changed", async () => {
    await insertShift(`clock_in, clock_out|now() - interval '2 h', now() - interval '1 h'`);
    await db.exec(`UPDATE volunteer_shifts SET rejected_by = 'A1', rejected_at = now(), review_note = 'no'`);
    expect(await fails(`UPDATE volunteer_shifts SET clock_out = now()`)).toMatch(/has been reviewed/);
    expect(await fails(`UPDATE volunteer_shifts SET rejected_by = NULL, rejected_at = NULL, verified = true, verified_by = 'A1', verified_at = now()`)).toMatch(/has been reviewed/);
  });

  it("volunteer_shifts and volunteer_settings stay closed to anon and authenticated", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      try {
        expect(await fails(`SELECT * FROM volunteer_shifts`)).toMatch(/permission denied/);
        expect(await fails(`SELECT * FROM volunteer_settings`)).toMatch(/permission denied/);
      } finally { await db.exec("RESET ROLE"); }
    }
  });

  it("adds a nullable date_of_birth to volunteers", async () => {
    await db.exec(`UPDATE volunteers SET date_of_birth = '2010-05-01' WHERE id = 'V1'`);
    const r = (await db.query<{ id: string; dob: string | null }>(`SELECT id, date_of_birth::text AS dob FROM volunteers ORDER BY id`)).rows;
    expect(r).toEqual([{ id: "V1", dob: "2010-05-01" }, { id: "V2", dob: null }]);
    expect(await fails(`UPDATE volunteers SET date_of_birth = '1850-01-01' WHERE id = 'V2'`)).toMatch(/date_of_birth_plausible/);
  });

  it("records a paper waiver for each volunteer active at the time, and creates no online signature", async () => {
    const marked = (await db.query<{ volunteer_id: string; notes: string }>(
      `SELECT volunteer_id, notes FROM volunteer_onboarding_progress WHERE step = 'waiver' AND completed_at IS NOT NULL ORDER BY volunteer_id`)).rows;
    expect(marked.map((m) => m.volunteer_id)).toEqual(["V1", "V2"]);
    expect(marked[0].notes).toMatch(/^Paper waiver on file/);
    expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM waiver_signatures`)).rows[0].n).toBe(0);
  });

  it("refuses to run twice, changing nothing", async () => {
    expect(await fails(MIGRATION)).toMatch(/already has: .*location_check/);
    await db.exec("ROLLBACK").catch(() => {});
  });
});

describe("not applied", () => {
  beforeEach(async () => { await fresh(); });

  it("rolls back entirely if a volunteer already has two open shifts", async () => {
    await insertShift(`clock_in|now() - interval '1 h'`);
    await insertShift(`clock_in|now()`); // possible before: the old index was not unique
    expect(await fails(MIGRATION)).toMatch(/could not create unique index|duplicate key/);
    await db.exec("ROLLBACK").catch(() => {});
    const cols = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'volunteer_shifts' AND column_name = 'auto_closed'`)).rows[0].n;
    expect(cols).toBe(0);
  });

  it("marks only active volunteers of MCAS as having a paper waiver", async () => {
    const OTHER = "11111111-1111-1111-1111-111111111111";
    await db.exec(`INSERT INTO platform_customers VALUES ('${OTHER}', 'Other Shelter', 'shelter');
      INSERT INTO volunteers (id, platform_customer_id, email, first_name, last_name, status) VALUES
        ('P1', '${MCAS}', 'p1@example.com', 'Pat', 'Pending', 'pending'),
        ('I1', '${MCAS}', 'i1@example.com', 'Ina', 'Inactive', 'inactive'),
        ('O1', '${OTHER}', 'o1@example.com', 'Otto', 'Other', 'active')`);
    await db.exec(MIGRATION);
    const ids = (await db.query<{ volunteer_id: string }>(
      `SELECT volunteer_id FROM volunteer_onboarding_progress WHERE step = 'waiver' ORDER BY volunteer_id`)).rows.map((r) => r.volunteer_id);
    expect(ids).toEqual(["V1", "V2"]);
  });

  it("refuses to run if volunteers already has date_of_birth, changing nothing", async () => {
    await db.exec(`ALTER TABLE volunteers ADD COLUMN date_of_birth date`);
    expect(await fails(MIGRATION)).toMatch(/already has date_of_birth/);
    await db.exec("ROLLBACK").catch(() => {});
    const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM volunteer_onboarding_progress`)).rows[0].n;
    expect(n).toBe(0);
  });

  it("the verification query reports it missing", async () => {
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY.replace(/'public\.volunteer_shifts'::regclass/g, "to_regclass('public.volunteer_shifts')"))).rows;
    expect(rows.find((r) => r.object === "volunteer_shifts: new columns present")!.ok).toBe(false);
  });
});
