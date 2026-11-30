import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { nullifyEmptyDates, nullifyEmptyBooleans } from "../lib/sanitize";

const DATES = ["dob", "rabies_expiry", "hold_start_date"];
const BOOLS = ["is_dangerous", "is_cruelty_case", "fixed"];
const clean = (o: Record<string, unknown>) => nullifyEmptyBooleans(nullifyEmptyDates(o, DATES), BOOLS);

// Partial saves must never write to fields they do not mention.
describe("sanitizers on partial updates", () => {
  it("a kennel move sends the kennel and nothing else", () => {
    expect(clean({ kennel: "B-3" })).toStrictEqual({ kennel: "B-3" });
  });

  it("never turns an undefined field into null on the wire", () => {
    expect(JSON.parse(JSON.stringify(clean({ is_dangerous: undefined, dob: undefined })))).toEqual({});
  });

  it("keeps real values, including false", () => {
    expect(clean({ is_dangerous: true, fixed: false, dob: "2024-01-02" }))
      .toStrictEqual({ is_dangerous: true, fixed: false, dob: "2024-01-02" });
  });

  it("still converts empty strings and radio values that are present", () => {
    expect(clean({ dob: "", is_dangerous: "", fixed: "yes" })).toStrictEqual({ dob: null, is_dangerous: null, fixed: true });
    expect(clean({ fixed: "no", is_dangerous: "unknown" })).toStrictEqual({ fixed: false, is_dangerous: null });
  });

  it("passes an explicit null through, so a field can be cleared on purpose", () => {
    expect(clean({ kennel: null, dob: null })).toStrictEqual({ kennel: null, dob: null });
  });

  it("does not mutate its input", () => {
    const input = { dob: "" };
    clean(input);
    expect(input).toEqual({ dob: "" });
  });
});

describe("kennel clears reach the database", () => {
  // undefined is dropped by JSON, so `kennel: undefined` in an update clears nothing.
  it.each([
    "app/kennels/page.tsx", "components/animals/AnimalDetail.tsx",
    "components/animals/AdoptionFromDetailModal.tsx", "components/animals/ReturnAnimalModal.tsx", "lib/data.ts",
  ])("%s never clears a kennel with undefined", (f) => {
    const src = readFileSync(f, "utf8");
    expect(src).not.toMatch(/kennel: undefined/);
    expect(src).not.toMatch(/(updateAnimal|save)\([^;]*kennel:[^,}]*undefined/);
  });
});

describe("queries list their columns", () => {
  const data = readFileSync("lib/data.ts", "utf8");
  const fn = (name: string) => { const i = data.indexOf(`function ${name}(`); return data.slice(i, data.indexOf("\n}", i)); };

  it.each(["fetchFloorplanAnimals", "fetchAnimalSummaries", "fetchKennelCardAnimals", "fetchRabiesRecords",
    "fetchKennelCardMedical", "getShelterStaff", "fetchPublicAnimal"])("%s exists and lists its columns", (name) => {
    expect(fn(name).length).toBeGreaterThan(40);
    expect(fn(name)).not.toMatch(/select\(["'`]\*/);
    expect(fn(name)).not.toMatch(/import_source|signature_data/);
  });

  it("the public profile filters on show_on_website in the query", () => {
    expect(fn("fetchPublicAnimal")).toContain('.eq("show_on_website", true)');
  });

  it("the foster portal selects no wildcard from animals or people", () => {
    expect(readFileSync("app/foster-portal/page.tsx", "utf8")).not.toMatch(/from\("(animals|people)"\)\s*\.select\("\*"/);
  });
});
