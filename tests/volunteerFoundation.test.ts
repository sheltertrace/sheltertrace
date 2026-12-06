// Volunteer PWA — Phase 1 foundation migration, run against a minimal stand-in
// for the real schema (platform_customers, staff_accounts, animals already
// exist in production; this test recreates just enough of them, including an
// updated_at trigger on animals like production's).
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { newDb } from "./helpers/pg";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MIGRATION = readFileSync(path.resolve(__dirname, "../supabase/migrations/20260928140000_volunteer_foundation.sql"), "utf8");
const VERIFY = readFileSync(path.resolve(__dirname, "../supabase/verify/20260928140000_volunteer_foundation_verify.sql"), "utf8");
const MCAS = "cdd3410d-f112-4be8-acb6-15b1e103815d";
const CLINIC = "fa08e041-ac36-4693-b0ce-7163abf7aa8f";

let db: PGlite;

async function asAnon<T>(fn: () => Promise<T>): Promise<T> {
  await db.exec("SET ROLE anon");
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
}

const LOCKED_TABLES = [
  "volunteer_settings", "volunteers", "volunteer_handling_levels", "volunteer_programs",
  "volunteer_onboarding_progress", "waiver_versions", "waiver_signatures", "volunteer_shifts",
  "animal_volunteer_activities", "animal_volunteer_photos",
  "volunteer_login_codes", "volunteer_login_sessions",
];

async function baseSchema() {
  await db.exec(`
    DROP TABLE IF EXISTS animal_volunteer_photos, animal_volunteer_activities, volunteer_shifts,
      waiver_signatures, waiver_versions, volunteer_onboarding_progress, volunteer_programs,
      volunteer_handling_levels, volunteers, volunteer_settings, volunteer_login_sessions,
      volunteer_login_codes, animal_update_log CASCADE;
    DROP VIEW IF EXISTS animals_with_org;
    DROP TABLE IF EXISTS animals CASCADE;
    DROP TABLE IF EXISTS staff_accounts CASCADE;
    DROP TABLE IF EXISTS platform_customers CASCADE;

    -- Supabase grants anon/authenticated full access to every new table in public by default.
    -- Without this, the REVOKE in the migration would be untested.
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;

    CREATE TABLE platform_customers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      account_name TEXT NOT NULL,
      account_type TEXT NOT NULL DEFAULT 'shelter',
      created_at TIMESTAMPTZ DEFAULT now()
    );
    GRANT ALL ON platform_customers TO anon, authenticated;

    CREATE TABLE staff_accounts (
      id TEXT PRIMARY KEY DEFAULT replace(gen_random_uuid()::text, '-', ''),
      username TEXT UNIQUE NOT NULL,
      role TEXT,
      permissions JSONB DEFAULT '[]',
      active BOOLEAN DEFAULT true,
      platform_customer_id UUID
    );
    GRANT ALL ON staff_accounts TO anon, authenticated;

    CREATE TABLE animals (
      id TEXT PRIMARY KEY,
      name TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT '2026-07-01T00:00:00Z'
    );
    GRANT ALL ON animals TO anon, authenticated;

    -- Production moves updated_at on every UPDATE. Any UPDATE is also logged here.
    CREATE TABLE animal_update_log (animal_id TEXT);
    CREATE OR REPLACE FUNCTION animals_touch() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.updated_at = now(); INSERT INTO animal_update_log VALUES (NEW.id); RETURN NEW; END $$;
    CREATE TRIGGER animals_updated_at BEFORE UPDATE ON animals FOR EACH ROW EXECUTE FUNCTION animals_touch();
  `);
}

async function seed() {
  await db.exec(`
    INSERT INTO platform_customers (id, account_name, account_type) VALUES
      ('${MCAS}', 'Morgan County Animal Services', 'shelter'),
      ('${CLINIC}', 'AWA Georgia', 'clinic');
    INSERT INTO staff_accounts (id, username, role, permissions) VALUES
      ('A1', 'admin',   'Administrator',                              '["all"]'),
      ('A3', 'coord',   'Auxiliary Officer / Volunteer Coordinator',  '["animals","volunteers"]'),
      ('A4', 'vol',     'Volunteer',                                  '["volunteers"]');
    INSERT INTO animals (id, name) VALUES ('AN-1', 'Rex'), ('AN-2', 'Milo');
  `);
}

/** The script failed: roll back the editor's open transaction, then return the error. */
async function failRun(sql = MIGRATION): Promise<string> {
  try { await db.exec(sql); } catch (e) { await db.exec("ROLLBACK").catch(() => {}); return String((e as Error).message); }
  throw new Error("expected the migration to abort");
}

const exists = async (name: string) => (await db.query<{ r: string | null }>(`SELECT to_regclass('public.' || $1)::text AS r`, [name])).rows[0].r !== null;
const animalCols = async () => (await db.query<{ column_name: string }>(
  `SELECT column_name FROM information_schema.columns WHERE table_name = 'animals' ORDER BY column_name`)).rows.map((r) => r.column_name);

beforeAll(async () => { db = await newDb(); });

describe("normal case", () => {
  beforeEach(async () => { await baseSchema(); await seed(); await db.exec(MIGRATION); });

  it("assigns every existing animal to MCAS and adds the volunteer-gating columns", async () => {
    const rows = (await db.query<{ platform_customer_id: string; volunteer_level_required: number; volunteer_notes: string | null }>(
      `SELECT platform_customer_id, volunteer_level_required, volunteer_notes FROM animals ORDER BY id`)).rows;
    expect(rows).toEqual([
      { platform_customer_id: MCAS, volunteer_level_required: 1, volunteer_notes: null },
      { platform_customer_id: MCAS, volunteer_level_required: 1, volunteer_notes: null },
    ]);
  });

  it("never UPDATEs animals: no row trigger fires and updated_at is untouched", async () => {
    expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM animal_update_log`)).rows[0].n).toBe(0);
    const u = (await db.query<{ updated_at: Date }>(`SELECT updated_at FROM animals`)).rows;
    for (const r of u) expect(new Date(r.updated_at).toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("leaves new animals unassigned (no default), as before", async () => {
    await db.exec(`INSERT INTO animals (id, name) VALUES ('AN-3', 'New')`);
    const r = (await db.query<{ platform_customer_id: string | null; volunteer_level_required: number }>(
      `SELECT platform_customer_id, volunteer_level_required FROM animals WHERE id = 'AN-3'`)).rows[0];
    expect(r).toEqual({ platform_customer_id: null, volunteer_level_required: 1 });
  });

  it("creates no organization_id column and no animals_with_org view", async () => {
    const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM information_schema.columns WHERE column_name = 'organization_id'`)).rows[0].n;
    expect(n).toBe(0);
    expect(await exists("animals_with_org")).toBe(false);
  });

  it("does not touch staff permissions", async () => {
    const rows = (await db.query<{ id: string; permissions: string[] }>(`SELECT id, permissions FROM staff_accounts ORDER BY id`)).rows;
    expect(rows).toEqual([
      { id: "A1", permissions: ["all"] },
      { id: "A3", permissions: ["animals", "volunteers"] },
      { id: "A4", permissions: ["volunteers"] },
    ]);
  });

  it("every new table exists, has RLS enabled, and anon/authenticated have no privileges at all", async () => {
    for (const t of LOCKED_TABLES) {
      const rls = (await db.query<{ relrowsecurity: boolean }>(`SELECT relrowsecurity FROM pg_class WHERE relname = $1`, [t])).rows[0];
      expect(rls?.relrowsecurity, t).toBe(true);
      await expect(asAnon(() => db.query(`SELECT 1 FROM ${t}`)), t).rejects.toThrow(/permission denied/i);
      await expect(asAnon(() => db.query(`INSERT INTO ${t} DEFAULT VALUES`)), t).rejects.toThrow(/permission denied|null value|violates/i);
    }
  });

  it("does not create or rename the kiosk volunteer_sessions table", async () => {
    expect(await exists("volunteer_sessions")).toBe(false);
    expect(await exists("volunteer_login_sessions")).toBe(true);
  });

  it("volunteer_shifts computes duration only once clocked out, and enforces the source check", async () => {
    await db.exec(`INSERT INTO volunteers (id, platform_customer_id, email, first_name, last_name) VALUES ('V1', '${MCAS}', 'v@example.com', 'Vera', 'Volunteer')`);
    await db.exec(`INSERT INTO volunteer_shifts (id, volunteer_id, platform_customer_id, clock_in)
      VALUES ('33333333-3333-3333-3333-333333333333', 'V1', '${MCAS}', now() - interval '90 minutes')`);
    const dur = async () => (await db.query<{ d: number | null }>(`SELECT duration_minutes AS d FROM volunteer_shifts`)).rows[0].d;
    expect(await dur()).toBeNull();
    await db.exec(`UPDATE volunteer_shifts SET clock_out = clock_in + interval '90 minutes'`);
    expect(await dur()).toBe(90);
    await expect(db.query(`INSERT INTO volunteer_shifts (volunteer_id, platform_customer_id, clock_in, source)
      VALUES ('V1', '${MCAS}', now(), 'not-a-real-source')`)).rejects.toThrow(/violates check constraint/i);
  });

  it("a volunteer cannot be created against a nonexistent customer, and email is unique per customer", async () => {
    await expect(db.query(`INSERT INTO volunteers (platform_customer_id, email, first_name, last_name)
      VALUES ('99999999-9999-9999-9999-999999999999', 'x@example.com', 'X', 'Y')`)).rejects.toThrow(/violates foreign key/i);
    await db.exec(`INSERT INTO volunteers (platform_customer_id, email, first_name, last_name) VALUES ('${MCAS}', 'x@example.com', 'X', 'Y')`);
    await expect(db.query(`INSERT INTO volunteers (platform_customer_id, email, first_name, last_name)
      VALUES ('${MCAS}', 'x@example.com', 'X', 'Y')`)).rejects.toThrow(/unique/i);
  });

  it("refuses to run a second time and changes nothing", async () => {
    expect(await failRun()).toMatch(/Already exists: volunteer_settings, volunteers.*Nothing changed/);
    expect((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM animal_update_log`)).rows[0].n).toBe(0);
  });

  it("RLS is enabled on all 12 new tables and none has a policy", async () => {
    const rows = (await db.query<{ relname: string; relrowsecurity: boolean; policies: number }>(`
      SELECT c.relname, c.relrowsecurity,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) ORDER BY c.relname`, [LOCKED_TABLES])).rows;
    expect(rows.map((r) => r.relname)).toEqual([...LOCKED_TABLES].sort());
    for (const r of rows) {
      expect(r.relrowsecurity, r.relname).toBe(true);
      expect(r.policies, r.relname).toBe(0);
    }
  });

  it("the verification query reports every object ok", async () => {
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY)).rows;
    expect(rows.length).toBe(LOCKED_TABLES.length + 10);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
  });

  it("the verification query stays ok when an animal is added or edited after the migration", async () => {
    await db.exec(`INSERT INTO animals (id, name) VALUES ('AN-NEW', 'Intake before the code deploy')`);
    await db.exec(`INSERT INTO animals (id, name, platform_customer_id) VALUES ('AN-CLINIC', 'Clinic', '${CLINIC}')`);
    await db.exec(`UPDATE animals SET platform_customer_id = NULL WHERE id = 'AN-1'`);
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY)).rows;
    expect(rows.filter((r) => !r.ok)).toEqual([]);
  });
});

describe("the verification query catches a bad backfill", () => {
  it("reports existing animals assigned to the wrong customer", async () => {
    await baseSchema(); await seed();
    await db.exec(MIGRATION.replace(`ADD COLUMN platform_customer_id uuid DEFAULT '${MCAS}'`, `ADD COLUMN platform_customer_id uuid DEFAULT '${CLINIC}'`));
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY)).rows;
    expect(rows.filter((r) => !r.ok).map((r) => r.object)).toEqual(["animals.platform_customer_id: every animal that existed at migration time is MCAS"]);
  });
});

describe("the migration proves its own lock before committing", () => {
  beforeEach(async () => { await baseSchema(); await seed(); });
  it("rolls everything back if a table is left without RLS", async () => {
    const damaged = MIGRATION.replace("ALTER TABLE waiver_signatures             ENABLE ROW LEVEL SECURITY;\n", "");
    expect(damaged).not.toBe(MIGRATION);
    expect(await failRun(damaged)).toMatch(/Not locked: waiver_signatures\. Nothing changed/);
    for (const t of LOCKED_TABLES) expect(await exists(t), t).toBe(false);
    expect(await animalCols()).toEqual(["created_at", "id", "name", "updated_at"]);
  });
  it("rolls everything back if anon is left with access", async () => {
    const damaged = MIGRATION.replace("FROM PUBLIC, anon, authenticated;", "FROM PUBLIC, authenticated;");
    expect(await failRun(damaged)).toMatch(/Not locked: .*volunteers.*Nothing changed/);
    expect(await exists("volunteers")).toBe(false);
  });
  it("a policy on any table fails the check", async () => {
    const damaged = MIGRATION.replace("-- == 9.", "CREATE POLICY p ON volunteers FOR SELECT USING (false);\n-- == 9.");
    expect(await failRun(damaged)).toMatch(/Not locked: volunteers\. Nothing changed/);
  });
});

describe("animals inserts carry platform_customer_id", () => {
  const read = (f: string) => readFileSync(path.resolve(__dirname, "..", f), "utf8");
  const sourceFiles = (): string[] => {
    const root = path.resolve(__dirname, "..");
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, e.name);
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(e.name)) out.push(rel);
      }
    };
    for (const d of ["app", "components", "lib"]) walk(d);
    return out;
  };
  it("createAnimal is the only insert into animals in the app", () => {
    const files = sourceFiles();
    const inserts = files.flatMap((f) => [...read(f).matchAll(/from\(\s*["'`]animals["'`]\s*\)\s*\.(insert|upsert)\(/g)].map(() => f));
    expect(inserts.map((f) => f.replace(/\\/g, "/"))).toEqual(["lib/data.ts"]);
  });
  it("createAnimal sets it last, from the shared helper and the signed-in account", () => {
    const s = read("lib/data.ts");
    const fn = s.slice(s.indexOf("export async function createAnimal"), s.indexOf("if (error) throw error;", s.indexOf("export async function createAnimal")));
    expect(fn).toContain("const customer = animalPlatformCustomerId(getCurrentUser());");
    expect(fn).toMatch(/\.\.\.demoTag\(\), \.\.\.tenancy \}\)/);
  });
  it("the UUID lives only in lib/tenancy.ts among app files", () => {
    const files = sourceFiles();
    expect(files.filter((f) => read(f).includes(MCAS)).map((f) => f.replace(/\\/g, "/"))).toEqual(["lib/tenancy.ts"]);
  });
  it("uses the account's customer, else the shelter's", async () => {
    const { animalPlatformCustomerId } = await import("../lib/tenancy");
    expect(animalPlatformCustomerId({ platform_customer_id: CLINIC })).toBe(CLINIC);
    expect(animalPlatformCustomerId({ platform_customer_id: null })).toBe(MCAS);
    expect(animalPlatformCustomerId(null)).toBe(MCAS);
  });
});

describe("aborts with nothing changed", () => {
  beforeEach(async () => { await baseSchema(); await seed(); });

  const nothingChanged = async () => {
    for (const t of LOCKED_TABLES) expect(await exists(t), t).toBe(false);
    expect(await animalCols()).toEqual(["created_at", "id", "name", "updated_at"]);
  };

  it("when the MCAS row is missing", async () => {
    await db.exec(`DELETE FROM platform_customers WHERE id = '${MCAS}'`);
    expect(await failRun()).toMatch(/not the Morgan County Animal Services shelter row. Nothing changed/);
    await nothingChanged();
  });
  it("when the MCAS id is not a shelter", async () => {
    await db.exec(`UPDATE platform_customers SET account_type = 'clinic' WHERE id = '${MCAS}'`);
    expect(await failRun()).toMatch(/Nothing changed/);
    await nothingChanged();
  });
  it("when a volunteer table already exists", async () => {
    await db.exec(`CREATE TABLE volunteers (id text)`);
    expect(await failRun()).toMatch(/Already exists: volunteers\. Nothing changed/);
    await db.exec(`DROP TABLE volunteers`);
    await nothingChanged();
  });
  it("when animals already has organization_id", async () => {
    await db.exec(`ALTER TABLE animals ADD COLUMN organization_id uuid`);
    expect(await failRun()).toMatch(/animals already has: organization_id\. Nothing changed/);
    await db.exec(`ALTER TABLE animals DROP COLUMN organization_id`);
    await nothingChanged();
  });
  it("when an animals_with_org view exists", async () => {
    await db.exec(`CREATE VIEW animals_with_org AS SELECT id FROM animals`);
    expect(await failRun()).toMatch(/Already exists: animals_with_org/);
  });
  it("and the verification query reports the objects missing", async () => {
    const rows = (await db.query<{ object: string; ok: boolean }>(VERIFY)).rows;
    expect(rows.filter((r) => r.object.startsWith("table ")).every((r) => !r.ok)).toBe(true);
  });
});
