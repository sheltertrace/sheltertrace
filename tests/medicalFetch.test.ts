import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import type { MedicalRecord } from "../lib/types";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], cap: 1000, failAt: 0, short: false, noCount: false, reads: 0, selects: [] as string[] }));
vi.mock("../lib/supabase", () => ({
  supabase: {
    from: () => {
      let rows = [...db.rows];
      let from = 0, to = Infinity, counted = false;
      const q: Row = {};
      q.select = (cols: string, o?: { count?: string }) => { db.selects.push(cols); counted = o?.count === "exact"; return q; };
      q.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; };
      q.ilike = () => { rows = rows.filter((r) => /rabies/i.test(String(r.description))); return q; };
      q.in = (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return q; };
      q.not = () => q;
      q.order = () => q;
      q.range = (a: number, b: number) => { from = a; to = b; return q; };
      q.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        db.reads++;
        if (db.failAt === db.reads) return Promise.resolve({ data: null, error: { message: "read failed" }, count: null }).then(ok, bad);
        const data = db.short && db.reads > 1 ? [] : rows.slice(from, Math.min(to + 1, from + db.cap));
        return Promise.resolve({ data, error: null, count: counted && !db.noCount ? rows.length : null }).then(ok, bad);
      };
      return q;
    },
  },
}));
import { fetchIdexxOrders, fetchKennelCardMedical, fetchMedical, fetchMedicalForAnimals, fetchRabiesRecords } from "../lib/data";
import { buildKennelCardMedicalHTML, groupKennelCardMedical } from "../lib/kennelCardMedical";

const rec = (i: number, o: Row = {}) => ({ id: `M${i}`, animal_id: `A${i % 3}`, type: "Vaccination", description: "Rabies", date: "2026-06-18", status: "Completed", ...o });
beforeEach(() => Object.assign(db, { rows: Array.from({ length: 1450 }, (_, i) => rec(i)), cap: 1000, failAt: 0, short: false, noCount: false, reads: 0, selects: [] }));

const ids = ["A0", "A1", "A2"];
const loaders: [string, () => Promise<unknown[]>][] = [
  ["fetchMedical", () => fetchMedical()],
  ["fetchMedicalForAnimals", () => fetchMedicalForAnimals(ids)],
  ["fetchKennelCardMedical", () => fetchKennelCardMedical(ids)],
  ["fetchRabiesRecords", () => fetchRabiesRecords(ids)],
  ["fetchIdexxOrders", () => fetchIdexxOrders()],
];
describe.each(loaders)("%s is complete or it throws", (_, load) => {
  it("reads past the API cap", async () => expect(await load()).toHaveLength(1450));
  it("reads everything even if the server cap is lowered", async () => { db.cap = 500; expect(await load()).toHaveLength(1450); });
  it("throws when the first read fails", async () => { db.failAt = 1; await expect(load()).rejects.toMatchObject({ message: "read failed" }); });
  it("throws when a later page fails", async () => { db.failAt = 2; await expect(load()).rejects.toMatchObject({ message: "read failed" }); });
  it("throws when the server stops short", async () => { db.short = true; await expect(load()).rejects.toThrow("Only 1000 of 1450"); });
  it("throws when completeness cannot be confirmed", async () => { db.noCount = true; await expect(load()).rejects.toThrow("Could not confirm"); });
});

it("the kennel card loader reads only the requested animals and the approved columns", async () => {
  expect((await fetchKennelCardMedical(["A1"]) as MedicalRecord[]).every((m) => m.animal_id === "A1")).toBe(true);
  expect(db.selects).toEqual(["animal_id, type, description, date, next_due, vet, status, test_result, tested_by"]);
});

describe("kennel card medical section", () => {
  const T = "2026-12-01";
  const m = (o: Row) => ({ ...rec(0), ...o }) as unknown as MedicalRecord;
  const auto = (d: string) => m({ description: `${d} — Due (intake auto-scheduled)`, date: "2026-08-31", next_due: "2027-05-21", vet: "Auto-scheduled", status: "Administered" });
  const recs = [m({ type: "Spay/Neuter", description: "Neuter", vet: "Paradox" }), m({ vet: "Paradox" }), auto("DHPP"), auto("Bordetella"), auto("Strongid")];

  it("lists vaccines with a future next dose as given, with both dates", () => {
    const html = buildKennelCardMedicalHTML(recs, T);
    expect(html).toContain("Given / Completed (5)");
    expect(html.match(/2026-08-31/g)).toHaveLength(3);
    expect(html.match(/2027-05-21/g)).toHaveLength(3);
    expect(html).not.toMatch(/auto-scheduled|Upcoming/i);
    expect(html.match(/Not recorded/g)).toHaveLength(3);
  });
  it("puts every given record in exactly one list", () => {
    const g = groupKennelCardMedical([...recs, m({ next_due: "2026-01-01" }), m({ next_due: T })], T);
    expect([g.overdue.length, g.current.length]).toEqual([1, 6]);
  });
  it("never lists unconfirmed records as given, and says they exist", () => {
    const html = buildKennelCardMedicalHTML([m({ status: "Scheduled" }), m({ status: null }), m({ status: "Declined" })], T);
    expect(html).toContain("No administered records on file");
    expect(html).toContain("2 scheduled records not confirmed as given");
  });
  it("escapes record text", () => expect(buildKennelCardMedicalHTML([m({ description: "<b>x" })], T)).toContain("&lt;b&gt;x"));
});

describe("consumers do not hide a failed load", () => {
  const src = (f: string) => readFileSync(f, "utf8");
  it("both cards read per animal and close the window on failure", () => {
    const s = src("components/animals/AnimalDetail.tsx").replace(/\r\n/g, "\n");
    const card = s.slice(s.indexOf("const printKennelCard"), s.indexOf("return (\n", s.indexOf("const printKennelCard")));
    expect(card).toContain("fetchKennelCardMedical([animal.id])");
    expect(card.indexOf("w.close()")).toBeGreaterThan(-1);
    expect(card.indexOf("w.close()")).toBeLessThan(card.indexOf("document.write"));
    expect(card).not.toContain("animalMed");
    expect(src("app/kennels/page.tsx")).toContain("fetchKennelCardMedical(ids)");
  });
  it("a transfer loads medical before it is recorded", () => {
    const s = src("components/transfers/TransferWizard.tsx");
    const load = s.indexOf("await fetchMedicalForAnimals(ids)");
    expect(load).toBeGreaterThan(-1);
    expect(load).toBeLessThan(s.indexOf("await createTransfer("));
    expect(s).not.toMatch(/medical_records: [^\n]*\|\| \[\]/);
  });
  it("the court packet does not substitute an empty history", () => expect(src("components/dispatch/CourtPacketDialog.tsx")).not.toMatch(/medicalByAnimal\[l\.animal_id\] = \[\]/));
  it("each screen shows a load error", () => {
    for (const f of ["app/medical/page.tsx", "app/clinic/page.tsx", "app/transfers/page.tsx", "components/reports/ReportBuilder.tsx", "components/dispatch/CourtPacketDialog.tsx"]) expect(src(f), f).toMatch(/\{loadError/);
    expect(src("app/dashboard/page.tsx")).toContain("{medicalError && (");
    expect(src("app/admin/page.tsx")).toContain("{idexxOrdersError}");
  });
});
