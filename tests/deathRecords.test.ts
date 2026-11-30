// The death-record migration, exercised as the anon role (the public key).
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { newDb, resetStaffTables, MIGRATIONS } from "./helpers/pg";
import { buildDeathUpdate, validateDeath, deathTimeLabel, type DiedInCareData } from "../lib/deathRecord";
import { correctionChanges } from "../lib/recordCorrections";
import { nullifyEmptyBooleans, nullifyEmptyDates } from "../lib/sanitize";

const MIGRATION = readFileSync("supabase/migrations/20261130150000_death_record_protection.sql", "utf8");
let db: PGlite;
let tok: Record<string, string>;
type R = { ok: boolean; error?: string; corrections?: Record<string, unknown>[] };

async function anon<T>(fn: () => Promise<T>): Promise<T> {
  await db.exec("SET ROLE anon");
  try { return await fn(); } finally { await db.exec("RESET ROLE"); }
}
const row = async (id: string) => (await db.query<Record<string, unknown>>("SELECT *, death_date::text dd, death_time::text dt FROM animals WHERE id=$1", [id])).rows[0];
const correct = (who: string, id: string, changes: object, reason = "Per the paper file") =>
  anon(async () => (await db.query<{ r: R }>("SELECT correct_animal_record($1,$2,$3,$4) r", [tok[who] ?? who, id, JSON.stringify(changes), reason])).rows[0].r);
const history = async (id: string) => (await db.query<Record<string, Record<string, unknown>>>("SELECT * FROM animal_record_corrections WHERE animal_id=$1 ORDER BY id", [id])).rows;
const upd = (set: string, id = "D1") => anon(() => db.exec(`UPDATE animals SET ${set} WHERE id='${id}'`));

beforeAll(async () => { db = await newDb(); });
beforeEach(async () => {
  await db.exec("DROP TABLE IF EXISTS animals CASCADE; DROP TABLE IF EXISTS animal_record_corrections CASCADE; DROP TABLE IF EXISTS staff_session_secret CASCADE;");
  await resetStaffTables(db);
  await db.exec(`INSERT INTO staff_accounts (id, username, password_hash, first_name, last_name, role, permissions) VALUES
    ('A1','admin','x','Alex','Admin','Administrator','["all"]'), ('O1','off','x','Olly','Officer','Officer','["all"]'), ('C1','cad','x','Cli','Nic','Clinic Admin','[]')`);
  await db.exec(MIGRATIONS.credentials); await db.exec(MIGRATIONS.writeLockdown); await db.exec(MIGRATIONS.sessionSigning);
  await db.exec(`CREATE TABLE animals (id text primary key, name text, status text, sub_status text, kennel text, updated_by text, updated_at timestamptz,
      is_dangerous boolean, is_cruelty_case boolean, show_on_website boolean, euthanasia jsonb,
      death_date date, death_time time, cause_of_death text, death_location text, death_notes text, body_disposition text,
      death_recorded_by text, death_recorded_at timestamptz);
    GRANT ALL ON animals TO anon;
    INSERT INTO animals (id,name,status,kennel,is_dangerous,is_cruelty_case) VALUES ('L1','Live','Available','B-1',true,true);
    INSERT INTO animals (id,name,status,kennel,death_date,death_time,cause_of_death,death_location,death_notes,body_disposition,death_recorded_by,death_recorded_at) VALUES
     ('D1','Dead','Died in Care','CRF-1','2026-10-01','06:00','Injury','In Kennel','Found at morning rounds','Cremated','K C','2026-10-02T16:00Z');`);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run twice
  tok = {};
  for (const id of ["A1", "O1", "C1"]) tok[id] = (await db.query<{ t: string }>("SELECT staff__issue_session($1) t", [id])).rows[0].t;
});

describe("direct writes cannot damage a death record", () => {
  it.each(["death_date=null", "death_time=null", "cause_of_death=null", "death_location=null", "death_notes=''", "body_disposition=null",
    "death_recorded_by=null", "death_recorded_at=null", "death_time='07:00'", "death_time_unknown=true", "death_vet_name='x'"])("rejects %s", async (set) => {
    await expect(upd(set)).rejects.toThrow(/logged correction/);
  });
  it("rejects the exact payload the old sanitizer sent on a kennel move", async () => {
    await expect(upd("kennel='B-3', death_date=null, is_dangerous=null")).rejects.toThrow();
    expect(await row("D1")).toMatchObject({ dd: "2026-10-01", kennel: "CRF-1" });
  });
  it.each(["Available", "Euthanized", "Adopted", "Quarantine"])("rejects a direct status change to %s", async (s) => {
    await expect(upd(`status='${s}'`)).rejects.toThrow(/logged correction/);
  });
  it("rejects a new kennel but allows clearing one", async () => {
    await expect(upd("kennel='B-9'")).rejects.toThrow(/kennel/);
    await upd("kennel=null");
    expect((await row("D1")).kennel).toBeNull();
  });
  it("still allows unrelated edits, and saving the same values again", async () => {
    await upd("name='Renamed', status='Died in Care', death_date='2026-10-01'");
    expect((await row("D1")).name).toBe("Renamed");
  });
});

describe("safety flags and normal animals", () => {
  it.each(["is_dangerous", "is_cruelty_case"])("%s cannot be blanked directly", async (f) => {
    await expect(upd(`${f}=null`, "L1")).rejects.toThrow(/cannot be blanked/);
  });
  it("a normal kennel move and status change work", async () => {
    await upd("kennel='B-2', status='Quarantine'", "L1");
    expect(await row("L1")).toMatchObject({ kennel: "B-2", status: "Quarantine" });
  });
  it("Died in Care needs a date and cause", async () => {
    await expect(upd("status='Died in Care'", "L1")).rejects.toThrow(/requires a date and cause/);
  });
  it("a blanked flag goes through a logged correction", async () => {
    expect((await correct("A1", "L1", { is_dangerous: null })).ok).toBe(true);
    expect((await row("L1")).is_dangerous).toBeNull();
    expect((await history("L1"))[0].original_values).toEqual({ is_dangerous: true });
    await expect(upd("is_cruelty_case=null", "L1")).rejects.toThrow(); // the bypass does not outlive the call
  });
});

describe("corrections", () => {
  it.each([["O1", "forbidden"], ["C1", "forbidden"], ["garbage", "session"]])("%s is refused (%s)", async (who, error) => {
    expect(await correct(who, "D1", { death_time: "07:00" })).toMatchObject({ ok: false, error });
    expect((await row("D1")).dt).toBe("06:00:00");
    expect(await history("D1")).toEqual([]);
  });
  it("a deactivated Administrator's token is refused", async () => {
    await db.exec("UPDATE staff_accounts SET active=false WHERE id='A1'");
    expect(await correct("A1", "D1", { death_time: "07:00" })).toMatchObject({ ok: false, error: "session" });
  });
  it("requires a reason", async () => {
    expect(await correct("A1", "D1", { death_time: "07:00" }, "   short  ")).toMatchObject({ ok: false, error: "reason_required" });
  });
  it("changes only what was sent and keeps the original, author and reason", async () => {
    const before = await row("D1");
    expect((await correct("A1", "D1", { death_time: "07:00" })).ok).toBe(true);
    const after = await row("D1");
    expect(after).toMatchObject({ dt: "07:00:00", dd: before.dd, cause_of_death: "Injury", death_notes: before.death_notes });
    expect((await history("D1"))[0]).toMatchObject({ corrected_by_id: "A1", corrected_by_name: "Alex Admin", reason: "Per the paper file",
      original_values: { death_time: "06:00:00" }, new_values: { death_time: "07:00:00" } });
  });
  it("each correction appends; none replaces", async () => {
    await correct("A1", "D1", { death_time: "07:00" }); await correct("A1", "D1", { death_time: "08:00" });
    expect((await history("D1")).map((h) => h.original_values.death_time)).toEqual(["06:00:00", "07:00:00"]);
  });
  it("Died in Care to Euthanized keeps the death record and needs a reason", async () => {
    expect(await correct("A1", "D1", { status: "Euthanized" })).toMatchObject({ error: "euthanasia_reason_required" });
    expect((await correct("A1", "D1", { status: "Euthanized", euthanasia_reason: "Owner Request" })).ok).toBe(true);
    expect(await row("D1")).toMatchObject({ status: "Euthanized", dd: "2026-10-01", euthanasia: { date: "2026-10-01", reason: "Owner Request" } });
    expect((await history("D1"))[0].original_values).toMatchObject({ status: "Died in Care" });
    await expect(upd("death_date=null")).rejects.toThrow(); // still protected afterwards
  });
  it("a death recorded in error is cleared, kept in history, and the animal can be recorded again", async () => {
    expect((await correct("A1", "D1", { status: "Foster" })).ok).toBe(true);
    expect(await row("D1")).toMatchObject({ status: "Foster", dd: null, death_recorded_at: null });
    expect((await history("D1"))[0].original_values).toMatchObject({ death_date: "2026-10-01", cause_of_death: "Injury", death_notes: "Found at morning rounds" });
    await upd("status='Died in Care', death_date='2026-11-01', cause_of_death='Unknown'");
  });
  it.each([[{ death_date: null }, "required_field_blank"], [{ death_notes: " " }, "required_field_blank"], [{ cause_of_death: "Other" }, "cause_other_required"],
    [{ kennel: "B-1" }, "field_not_correctable"], [{ status: "Nonsense" }, "status_not_correctable"], [{ death_time: "06:00" }, "no_change"]])("refuses %j (%s)", async (c, error) => {
    expect(await correct("A1", "D1", c)).toMatchObject({ ok: false, error });
    expect(await history("D1")).toEqual([]);
  });
  it("cannot record a death through the correction path", async () => {
    expect(await correct("A1", "L1", { death_date: "2026-10-01" })).toMatchObject({ error: "no_death_record" });
  });
  it("anon cannot reach the internal function, or read, edit or forge history", async () => {
    await correct("A1", "D1", { death_time: "07:00" });
    await expect(anon(() => db.exec(`SELECT animal__apply_correction('D1','{"death_time":"01:00"}','because I say so','A1','x')`))).rejects.toThrow(/permission denied/);
    for (const q of ["SELECT * FROM animal_record_corrections", "DELETE FROM animal_record_corrections", "INSERT INTO animal_record_corrections (animal_id) VALUES ('x')"])
      await expect(anon(() => db.exec(q))).rejects.toThrow(/permission denied/);
    await expect(db.exec("UPDATE animal_record_corrections SET reason='x'")).rejects.toThrow(/append-only/);
  });
  it("history needs a signed-in shelter session", async () => {
    await correct("A1", "D1", { death_time: "07:00" });
    const get = (t: string) => anon(async () => (await db.query<{ r: R }>("SELECT get_animal_record_corrections($1,'D1') r", [t])).rows[0].r);
    expect((await get(tok.O1)).corrections).toHaveLength(1);
    expect(await get("nope")).toMatchObject({ ok: false, error: "session" });
  });
});

describe("the Died in Care form", () => {
  const ok: DiedInCareData = { death_date: "2026-11-30", death_time: "", death_time_unknown: false, cause_of_death: "Injury", cause_of_death_other: "", death_location: "In Kennel",
    death_notes: "Found unresponsive at rounds.", body_disposition: "Cremated", death_attending_staff: "K C", vet_contacted: "no", vet_name: "" };
  const now = new Date("2026-11-30T20:00:00Z");
  it("accepts a blank time and writes null, not ''", () => {
    expect(validateDeath(ok, "2026-11-30")).toEqual([]);
    expect(buildDeathUpdate(ok, "K C", now)).toMatchObject({ death_time: null, death_time_unknown: false });
  });
  it("tells unknown apart from not filled in", () => {
    expect(buildDeathUpdate({ ...ok, death_time: "09:00", death_time_unknown: true }, "K", now)).toMatchObject({ death_time: null, death_time_unknown: true });
    expect([deathTimeLabel({ death_time_unknown: true }), deathTimeLabel({}), deathTimeLabel({ death_time: "09:05:00" })]).toEqual(["Unknown / found deceased", "Not recorded", "09:05"]);
  });
  it.each([[{ cause_of_death: "Other" }], [{ vet_contacted: "" }], [{ vet_contacted: "yes" }], [{ death_notes: "too short" }], [{ death_date: "2026-12-01" }], [{ death_attending_staff: " " }]])("rejects %j", (p) => {
    expect(validateDeath({ ...ok, ...(p as Partial<DiedInCareData>) }, "2026-11-30")).toHaveLength(1);
  });
  it("never pre-fills the clock", () => {
    const src = readFileSync("components/animals/DiedInCareModal.tsx", "utf8");
    expect(src).toContain('death_time: "",');
    expect(src).not.toMatch(/toLocaleTimeString|now24Time|nowTime/);
  });
  it("a later kennel move sends no death field", () => {
    const clean = nullifyEmptyBooleans(nullifyEmptyDates({ kennel: "B-3" }, ["death_date"]), ["death_time_unknown"]);
    expect(clean).toStrictEqual({ kennel: "B-3" });
  });
  it("a correction sends only edited fields", () => {
    const b = { death_time: "09:00", death_time_unknown: false, death_vet_contacted: "", death_notes: "n" };
    expect(correctionChanges(b, { ...b })).toEqual({});
    expect(correctionChanges(b, { ...b, death_time: "", death_time_unknown: true, death_vet_contacted: "no" })).toEqual({ death_time: null, death_time_unknown: true, death_vet_contacted: false });
  });
});
