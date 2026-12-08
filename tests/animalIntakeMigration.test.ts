// 20261208150000_animal_intake_completed_at.sql and the fixed repair (PREVIEW /
// APPLY), in PGlite (real Postgres). The backfill must not move updated_at on
// any row (it is evidence), must leave the trigger on, and must refuse a table
// with triggers it was not written for. The repair sets fixed = true only from
// a Completed record that agrees with the animal, never writes false, and
// refuses to run if the records are not as previewed.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { newDb } from "./helpers/pg";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const file = (f: string) => path.resolve(__dirname, "..", f);
const MIGRATION = readFileSync(file("supabase/migrations/20261208150000_animal_intake_completed_at.sql"), "utf8");
const VERIFY = readFileSync(file("supabase/verify/20261208150000_animal_intake_completed_at_verify.sql"), "utf8");
const PREVIEW_F = file("supabase/audit/20261208_fixed_repair_preview.sql");
const APPLY_F = file("supabase/audit/20261208_fixed_repair_apply.sql");

let db: PGlite;
const rows = async <T>(sql: string) => (await db.query<T>(sql)).rows;
const fails = async (sql: string) => {
  try { await db.exec(sql); } catch (e) { return String((e as Error).message); }
  throw new Error("expected the statement to fail");
};

async function fresh() {
  await db.exec(`
    DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT USAGE ON SCHEMA public TO anon, authenticated;
    CREATE TABLE animals (
      id text PRIMARY KEY, name text, sex text, status text, fixed boolean, kennel text,
      intake_date date, created_at timestamptz, updated_at timestamptz
    );
    CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
    CREATE TRIGGER animals_updated_at BEFORE UPDATE ON animals FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    CREATE FUNCTION animals_protect_records() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER animals_protect_records BEFORE UPDATE ON animals FOR EACH ROW EXECUTE FUNCTION animals_protect_records();

    CREATE TABLE medical_records (id text PRIMARY KEY, animal_id text, animal_name text, type text, description text,
      date date, status text, vet text, created_at timestamptz DEFAULT now(), created_by text);
    CREATE TABLE staff_accounts (id text PRIMARY KEY, username text, role text, first_name text, last_name text, active boolean);
    CREATE TABLE animal_record_corrections (id bigserial PRIMARY KEY, animal_id text NOT NULL, corrected_at timestamptz NOT NULL DEFAULT now(),
      corrected_by_id text NOT NULL, corrected_by_name text NOT NULL, reason text NOT NULL, original_values jsonb NOT NULL, new_values jsonb NOT NULL);

    INSERT INTO animals VALUES
      ('A-1', 'Old Timer', 'Male', 'Available', true, 'A-1', '2025-01-02', '2025-01-02 09:00+00', '2025-03-04 10:00+00'),
      ('A-2', 'No Created', 'Female', 'Available', null, null, '2025-02-03', null, '2025-02-05 10:00+00'),
      ('A-3', 'Nothing', 'Female', 'Available', null, null, null, null, null),
      ('SB-9', 'Imported', 'Male', 'Adopted', false, null, '2020-05-05', '2026-11-30 12:00+00', '2026-11-30 12:00+00');
  `);
}

beforeAll(async () => { db = await newDb(); });
beforeEach(fresh);

describe("intake_completed_at migration", () => {
  it("backfills created_at (or intake_date), leaves updated_at on every row exactly as it was", async () => {
    const before = await rows<{ id: string; updated_at: string | null }>(`SELECT id, updated_at::text FROM animals ORDER BY id`);
    await db.exec(MIGRATION);
    const after = await rows<{ id: string; updated_at: string | null; ic: string | null; ca: string | null }>(
      `SELECT id, updated_at::text, intake_completed_at::text AS ic, created_at::text AS ca FROM animals ORDER BY id`);
    expect(after.map((r) => [r.id, r.updated_at])).toEqual(before.map((r) => [r.id, r.updated_at]));
    expect(Object.fromEntries(after.map((r) => [r.id, r.ic]))).toEqual({
      "A-1": after[0].ca, "A-2": (await rows<{ t: string }>(`SELECT '2025-02-03'::date::timestamptz::text AS t`))[0].t,
      "A-3": null, "SB-9": after[3].ca,
    });
  });

  it("leaves the updated_at trigger on: the next edit moves updated_at", async () => {
    await db.exec(MIGRATION);
    await db.exec(`UPDATE animals SET name = 'Renamed' WHERE id = 'A-1'`);
    const [r] = await rows<{ moved: boolean }>(`SELECT updated_at > '2025-03-04 10:00+00' AS moved FROM animals WHERE id = 'A-1'`);
    expect(r.moved).toBe(true);
    const [t] = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'animals'::regclass AND NOT tgisinternal AND tgenabled = 'O'`);
    expect(t.n).toBe(2);
  });

  it("new animals start NULL: only the app's completion paths set it", async () => {
    await db.exec(MIGRATION);
    await db.exec(`INSERT INTO animals (id, name, created_at) VALUES ('SB-10', 'New import', now())`);
    const [r] = await rows<{ ic: string | null }>(`SELECT intake_completed_at AS ic FROM animals WHERE id = 'SB-10'`);
    expect(r.ic).toBeNull();
  });

  it("refuses a table with a trigger it was not written for, changing nothing", async () => {
    await db.exec(`CREATE FUNCTION audit_animals() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER animals_history AFTER UPDATE ON animals FOR EACH ROW EXECUTE FUNCTION audit_animals();`);
    expect(await fails(MIGRATION)).toMatch(/triggers this migration was not written for: animals_history/);
    await db.exec(`ROLLBACK`).catch(() => {});
    const cols = await rows(`SELECT 1 FROM information_schema.columns WHERE table_name = 'animals' AND column_name = 'intake_completed_at'`);
    expect(cols).toHaveLength(0);
  });

  it("refuses to run twice", async () => {
    await db.exec(MIGRATION);
    expect(await fails(MIGRATION)).toMatch(/already exists/);
    await db.exec(`ROLLBACK`).catch(() => {});
  });

  it("the verification query is all true", async () => {
    await db.exec(MIGRATION);
    const out = await rows<{ check: string; ok: boolean }>(VERIFY);
    expect(out.length).toBeGreaterThanOrEqual(8);
    expect(out.filter((r) => !r.ok)).toEqual([]);
  });
});

describe.skipIf(!existsSync(APPLY_F) || !existsSync(PREVIEW_F))("fixed repair: PREVIEW then APPLY", () => {
  const PREVIEW = existsSync(PREVIEW_F) ? readFileSync(PREVIEW_F, "utf8") : "";
  const APPLY = existsSync(APPLY_F) ? readFileSync(APPLY_F, "utf8") : "";
  const withExpected = (n: number, fp: string) => APPLY
    .replace(/expected_count\s+int\s+:= \d+;/, `expected_count int := ${n};`)
    .replace(/expected_fingerprint text := '[0-9a-f]+';/, `expected_fingerprint text := '${fp}';`);

  beforeEach(async () => {
    await db.exec(`
      INSERT INTO staff_accounts VALUES ('S-1', 'wstevenson', 'Administrator', 'Will', 'S', true);
      INSERT INTO animals (id, name, sex, status, fixed, created_at, updated_at) VALUES
        ('R-ok', 'Daisy', 'Female', 'Available', null, now(), '2026-10-01 10:00+00'),
        ('R-both', 'Max', 'Male', 'Available', null, now(), '2026-10-01 10:00+00'),
        ('R-sex', 'Ken', 'Male', 'Available', null, now(), '2026-10-01 10:00+00'),
        ('R-adm', 'Lake', 'Female', 'Available', null, now(), '2026-10-01 10:00+00'),
        ('R-false', 'Rocky', 'Male', 'Available', false, now(), '2026-10-01 10:00+00');
      INSERT INTO medical_records (id, animal_id, animal_name, type, description, date, status, vet) VALUES
        ('M-1', 'R-ok', 'Daisy', 'Spay/Neuter', 'Spay', '2026-09-15', 'Completed', 'Dr. Smith'),
        ('M-2', 'R-both', 'Max', 'Spay/Neuter', 'Neuter', '2026-09-16', 'Completed', 'Dr. Smith'),
        ('M-3', 'R-both', 'Max', 'Spay/Neuter', 'Neuter', '2026-09-10', 'Administered', 'Dr. Smith'),
        ('M-4', 'R-sex', 'Ken', 'Spay/Neuter', 'Spay', '2026-09-17', 'Completed', 'Dr. Smith'),
        ('M-5', 'R-adm', 'Lake', 'Spay/Neuter', 'Spay', '2026-07-17', 'Administered', 'Dr. Smith'),
        ('M-6', 'R-false', 'Rocky', 'Spay/Neuter', 'Neuter', '2026-09-01', 'Completed', 'Dr. Smith');
    `);
  });

  type P = { animal_id: string; medical_record_id: string; action: string; would_change: number; fingerprint: string };
  const preview = () => rows<P>(PREVIEW);

  it("PREVIEW is read-only and lists each candidate with what APPLY would do", async () => {
    const before = await rows(`SELECT * FROM animals ORDER BY id`);
    const p = await preview();
    expect(await rows(`SELECT * FROM animals ORDER BY id`)).toEqual(before);
    const act = Object.fromEntries(p.map((r) => [r.medical_record_id, r.action]));
    expect(act["M-1"]).toBe("SET fixed = true");
    expect(act["M-2"]).toBe("SET fixed = true");
    expect(act["M-3"]).toMatch(/^covered by this animal's Completed record/);
    expect(act["M-4"]).toMatch(/^HELD: Spay recorded on a Male animal/);
    expect(act["M-5"]).toMatch(/^HELD: record status is Administered/);
    expect(act["M-6"]).toBeUndefined(); // fixed is false, not NULL: not a candidate
    expect(new Set(p.map((r) => Number(r.would_change)))).toEqual(new Set([2]));
  });

  it("APPLY refuses to run when the records are not as previewed, and changes nothing", async () => {
    const before = await rows(`SELECT * FROM animals ORDER BY id`);
    expect(await fails(APPLY)).toMatch(/not as previewed: expected \d+ animals/);
    expect(await rows(`SELECT * FROM animals ORDER BY id`)).toEqual(before);
    expect(await rows(`SELECT * FROM animal_record_corrections`)).toEqual([]);
  });

  it("APPLY with the preview's values sets true only where previewed, logs the record, never writes false", async () => {
    const p = await preview();
    await db.exec(withExpected(Number(p[0].would_change), p[0].fingerprint));
    const fixed = Object.fromEntries((await rows<{ id: string; fixed: boolean | null }>(`SELECT id, fixed FROM animals WHERE id LIKE 'R-%'`)).map((r) => [r.id, r.fixed]));
    expect(fixed).toEqual({ "R-ok": true, "R-both": true, "R-sex": null, "R-adm": null, "R-false": false });
    const log = await rows<{ animal_id: string; corrected_by_id: string; original_values: Record<string, unknown>; new_values: Record<string, unknown> }>(
      `SELECT animal_id, corrected_by_id, original_values, new_values FROM animal_record_corrections ORDER BY animal_id`);
    expect(log.map((l) => [l.animal_id, l.new_values.source_medical_record_id])).toEqual([["R-both", "M-2"], ["R-ok", "M-1"]]);
    expect(log[1].original_values).toMatchObject({ fixed: null });
    expect(String(log[1].original_values.updated_at)).toMatch(/^2026-10-01/);
    expect(log[0].corrected_by_id).toBe("S-1");
  });

  it("APPLY aborts if a record changes after the preview", async () => {
    const p = await preview();
    await db.exec(`UPDATE medical_records SET status = 'Completed' WHERE id = 'M-5'`); // a new candidate appears
    expect(await fails(withExpected(Number(p[0].would_change), p[0].fingerprint))).toMatch(/not as previewed/);
    const [r] = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM animals WHERE fixed IS TRUE AND id LIKE 'R-%'`);
    expect(r.n).toBe(0);
  });

  it("the APPLY script cannot write false", () => {
    expect(APPLY).not.toMatch(/fixed\s*=\s*false/i);
    expect(APPLY.match(/UPDATE animals SET[^;]+;/g)).toEqual(["UPDATE animals SET fixed = true WHERE id = ANY (ids) AND fixed IS NULL;"]);
  });
});
