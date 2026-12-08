// Spay/neuter, rabies and intake status. Must fail if:
//   - NULL fixed renders as "No" (or "not altered", "Intact", "Agreement Required") anywhere
//   - a save writes false for an unknown
//   - an expired rabies tag reads as current
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({}) }));

import {
  FIXED_CHOICES, fixedFromAlteration, fixedFromChoice, fixedLabel, fixedState, fixedToChoice,
  intakeIncomplete, oneYearAfter, rabiesState, worstFixed, worstRabies, type RabiesVaccination,
} from "../lib/animalStatus";
import { FixedTag, IntakeTag, RabiesTag } from "../components/kennels/StatusTags";
import { buildIntakeFormHTML } from "../lib/intakeFormPrint";
import { buildClinicAnimalRecordHTML } from "../lib/clinicAnimalPrint";

const TODAY = "2026-12-08";
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

describe("fixed is three-state: NULL is unknown, never No", () => {
  it("only a real true/false is known", () => {
    expect(fixedState(true)).toBe("altered");
    expect(fixedState(false)).toBe("not_altered");
    for (const v of [null, undefined, "false", "", 0, "no"] as unknown[]) expect(fixedState(v as null), String(v)).toBe("unknown");
  });
  it("labels: NULL is Unknown", () => {
    expect(fixedLabel(true)).toBe("Yes");
    expect(fixedLabel(false)).toBe("No");
    expect(fixedLabel(null)).toBe("Unknown");
    expect(fixedLabel(undefined)).toBe("Unknown");
  });
  it("the edit dropdown shows Unknown for NULL and saves NULL for Unknown, never false", () => {
    expect(fixedToChoice(null)).toBe("Unknown");
    expect(FIXED_CHOICES).toContain("Unknown");
    expect(fixedFromChoice("Unknown")).toBeNull();
    expect(fixedFromChoice("")).toBeNull();
    expect(fixedFromChoice("Yes")).toBe(true);
    expect(fixedFromChoice("No")).toBe(false);
    for (const c of FIXED_CHOICES) expect(fixedFromChoice(fixedToChoice(fixedFromChoice(c)))).toBe(fixedFromChoice(c)); // round trip
    expect(fixedFromChoice(fixedToChoice(null))).toBeNull(); // re-saving an unknown keeps it unknown
  });
  it("field intake: only Intact is a recorded No; Unknown or blank saves NULL", () => {
    expect(fixedFromAlteration("Spayed")).toBe(true);
    expect(fixedFromAlteration("Neutered")).toBe(true);
    expect(fixedFromAlteration("Intact")).toBe(false);
    expect(fixedFromAlteration("Unknown")).toBeNull();
    expect(fixedFromAlteration("")).toBeNull();
  });
});

describe("printouts show an unknown as unknown", () => {
  it("intake form: NULL ticks 'Alteration unknown', not Spayed, Neutered or Intact", () => {
    const out = buildIntakeFormHTML({ id: "A-1", name: "Rex", sex: "Male", fixed: null });
    expect(out).toContain("☒ Alteration unknown");
    for (const box of ["Neutered", "Spayed", "Intact"]) expect(out).toContain(`☐ ${box}`);
    const known = buildIntakeFormHTML({ id: "A-1", name: "Rex", sex: "Male", fixed: false });
    expect(known).toContain("☒ Intact");
    expect(known).toContain("☐ Alteration unknown");
  });
  it("clinic record: NULL is not printed as No", () => {
    const record = (fixed: boolean | null) => buildClinicAnimalRecordHTML({ id: "A-1", name: "Rex", fixed } as never, {} as never, [], [], "Client", {} as never);
    const sterilized = (out: string) => /Sterilized[\s\S]{0,300}?>([^<]+)</.exec(out)?.[1]?.trim();
    expect(sterilized(record(false))).toBe("No");
    expect(sterilized(record(null))).not.toBe("No");
  });
});

describe("rabies: an expired tag is never current", () => {
  const vacc = (o: Partial<RabiesVaccination>): RabiesVaccination => ({ type: "Vaccination", description: "Rabies (1 yr)", status: "Administered", date: "2026-06-01", next_due: "2027-06-01", ...o });

  it("a tag with a past expiry is expired, not current", () => {
    expect(rabiesState({ rabies_tag: "MC-2023-118", rabies_expiry: "2024-03-01" }, [], TODAY)).toBe("expired");
  });
  it("a tag expiring today is still current; yesterday is expired", () => {
    expect(rabiesState({ rabies_tag: "T", rabies_expiry: TODAY }, [], TODAY)).toBe("current");
    expect(rabiesState({ rabies_tag: "T", rabies_expiry: "2026-12-07" }, [], TODAY)).toBe("expired");
  });
  it("a tag with no expiry cannot be confirmed: unknown, not current", () => {
    expect(rabiesState({ rabies_tag: "T", rabies_expiry: null }, [], TODAY)).toBe("unknown");
  });
  it("no tag and no vaccination is 'none', which is distinct from current", () => {
    expect(rabiesState({}, [], TODAY)).toBe("none");
    expect(rabiesState({ rabies_tag: "  " }, [], TODAY)).toBe("none");
  });
  it("a Scheduled (or Pending) vaccination was not given: it is no evidence", () => {
    expect(rabiesState({}, [vacc({ status: "Scheduled" })], TODAY)).toBe("none");
    expect(rabiesState({}, [vacc({ status: "Pending" })], TODAY)).toBe("none");
  });
  it("a given vaccination counts until its next-due date", () => {
    expect(rabiesState({}, [vacc({})], TODAY)).toBe("current");
    expect(rabiesState({}, [vacc({ status: "Completed" })], TODAY)).toBe("current");
    expect(rabiesState({}, [vacc({ date: "2023-01-01", next_due: "2024-01-01" })], TODAY)).toBe("expired");
  });
  it("no next-due date: one year from the date given (the shortest rabies validity), not 'current forever'", () => {
    expect(oneYearAfter("2026-03-15")).toBe("2027-03-15");
    expect(rabiesState({}, [vacc({ next_due: null, date: "2026-03-15" })], TODAY)).toBe("current");
    expect(rabiesState({}, [vacc({ next_due: null, date: "2025-03-15" })], TODAY)).toBe("expired");
    expect(rabiesState({}, [vacc({ next_due: null, date: null })], TODAY)).toBe("unknown");
  });
  it("a vaccination with no status cannot be confirmed as given: unknown", () => {
    expect(rabiesState({}, [vacc({ status: null })], TODAY)).toBe("unknown");
  });
  it("an expired tag does not hide a current vaccination, and an unknown outranks an expired", () => {
    expect(rabiesState({ rabies_tag: "T", rabies_expiry: "2023-01-01" }, [vacc({})], TODAY)).toBe("current");
    expect(rabiesState({ rabies_tag: "T", rabies_expiry: "2023-01-01" }, [vacc({ status: null })], TODAY)).toBe("unknown");
  });
  it("only rabies vaccinations count", () => {
    expect(rabiesState({}, [vacc({ description: "DHPP" })], TODAY)).toBe("none");
    expect(rabiesState({}, [vacc({ type: "Treatment" })], TODAY)).toBe("none");
  });
});

describe("a shared kennel shows its most urgent state", () => {
  it("rabies: expired > none > unknown > current", () => {
    expect(worstRabies(["current", "expired"])).toBe("expired");
    expect(worstRabies(["current", "none"])).toBe("none");
    expect(worstRabies(["current", "unknown"])).toBe("unknown");
    expect(worstRabies([])).toBeNull();
  });
  it("fixed: unknown > not altered > altered", () => {
    expect(worstFixed(["altered", "unknown"])).toBe("unknown");
    expect(worstFixed(["altered", "not_altered"])).toBe("not_altered");
  });
  it("intake: incomplete only when not set", () => {
    expect(intakeIncomplete({ intake_completed_at: null })).toBe(true);
    expect(intakeIncomplete({})).toBe(true);
    expect(intakeIncomplete({ intake_completed_at: "2026-12-08T10:00:00Z" })).toBe(false);
  });
});

describe("badges never rely on colour alone", () => {
  it("every state has its own text", () => {
    const texts = (["current", "expired", "unknown", "none"] as const).map((s) => html(createElement(RabiesTag, { state: s, size: "cell" })));
    expect(texts.map((t) => />([^<]+)</.exec(t)![1])).toEqual(["R✓", "R✗", "R?", "R–"]);
    const fixed = (["altered", "not_altered", "unknown"] as const).map((s) => html(createElement(FixedTag, { state: s, size: "cell" })));
    expect(fixed.map((t) => />([^<]+)</.exec(t)![1])).toEqual(["S/N✓", "S/N✗", "S/N?"]);
  });
  it("unknown is dashed, no-record is dotted, known states are solid", () => {
    expect(html(createElement(FixedTag, { state: "unknown", size: "inline" }))).toMatch(/border:1px dashed/);
    expect(html(createElement(RabiesTag, { state: "unknown", size: "inline" }))).toMatch(/border:1px dashed/);
    expect(html(createElement(RabiesTag, { state: "none", size: "inline" }))).toMatch(/border:1px dotted/);
    expect(html(createElement(FixedTag, { state: "not_altered", size: "inline" }))).toMatch(/border:1px solid/);
  });
  it("the S/N unknown badge never says Not altered", () => {
    const t = html(createElement(FixedTag, { state: "unknown", size: "inline" }));
    expect(t).toContain("S/N? Unknown");
    expect(t).not.toMatch(/S\/N✗|Not altered/);
  });
  it("the intake badge shows only an exception", () => {
    expect(html(createElement(IntakeTag, { incomplete: false, size: "cell" }))).toBe("");
    expect(html(createElement(IntakeTag, { incomplete: true, size: "inline" }))).toContain("Intake not complete");
  });
});

// ── Static: no code reads `fixed` by truthiness ─────────────────────────────
// The compiler cannot catch `a.fixed ? "Yes" : "No"` (boolean | null is a valid
// condition), and that expression prints NULL as "No". So: nothing outside
// lib/animalStatus may test fixed for truth.
describe("no code reads fixed by truthiness", () => {
  const root = path.resolve(__dirname, "..");
  let files: string[] = [];
  beforeAll(() => {
    files = ["app", "components", "lib"].flatMap((d) =>
      (readdirSync(path.join(root, d), { recursive: true }) as string[])
        .map((f) => `${d}/${f}`.replace(/\\/g, "/"))
        .filter((f) => /\.(ts|tsx)$/.test(f) && f !== "lib/animalStatus.ts"));
  });
  const BANNED: [string, RegExp][] = [
    ["x.fixed ? …", /\bfixed\s*\?(?![.?:])/],
    ["!x.fixed / !!x.fixed", /!\s*!?\s*[\w.)\]]*\bfixed\b(?!\s*(?:===|!==|==|!=))/],
    ["x.fixed && / x.fixed ||", /(?<!filters)\.fixed\s*(?:&&|\|\|)/], // filters.fixed is the report's "Yes"/"No"/"Unknown" string
    ["fixed === \"Yes\" (unknown saves false)", /fixed\s*===\s*["']Yes["']/],
    ["fixed: alteration === …", /fixed:\s*\w+\s*===/],
    ["x.fixed ? 1 : 0", /fixed\s*\?\s*1\s*:\s*0/],
  ];
  it.each(BANNED)("%s appears nowhere", (_name, re) => {
    const hits = files.flatMap((f) => readFileSync(path.join(root, f), "utf8").split("\n")
      .map((line, i) => ({ f, i: i + 1, line }))
      .filter(({ line }) => re.test(line) && !/position|toFixed|tableLayout|treatAsFixed/.test(line)));
    expect(hits.map((h) => `${h.f}:${h.i}: ${h.line.trim()}`)).toEqual([]);
  });
  it("the Virtual Shelter decides rabies only through rabiesState, with the shelter's date", () => {
    const page = readFileSync(path.join(root, "app/kennels/page.tsx"), "utf8");
    const body = /function getRabiesStatus\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(page)?.[1];
    expect(body?.trim()).toBe("return rabiesState(animal, medRecords.filter((m) => m.animal_id === animal.id), shelterDate(new Date()));");
    // rabies_tag may be printed on the card, but never used to pick a badge state.
    const tagUses = page.split("\n").filter((l) => /rabies_tag|rabies_expiry|next_due/.test(l));
    expect(tagUses.every((l) => /Rabies Tag: <strong>\$\{animal\.rabies_tag\}<\/strong>/.test(l))).toBe(true);
  });
  it("the animal edit dropdown and both intake wizards save through the three-state helpers", () => {
    const read = (f: string) => readFileSync(path.join(root, f), "utf8");
    expect(read("components/animals/AnimalDetail.tsx")).toMatch(/save\(\{\s*fixed:\s*fixedFromChoice\(e\.target\.value\)\s*\}\)/);
    expect(read("components/animals/IntakeWizard.tsx")).toMatch(/fixed:\s*fixedFromChoice\(fixed\)/);
    expect(read("components/fieldIntake/FieldIntakeWizard.tsx")).toMatch(/fixed:\s*fixedFromAlteration\(alteration\)/);
  });
});
