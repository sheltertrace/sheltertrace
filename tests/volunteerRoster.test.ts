import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, fail: "" as string, noCount: false, filters: [] as string[] }));
vi.mock("../lib/supabase", () => ({
  supabase: {
    from: (table: string) => {
      let rows = [...(db.tables[table] || [])];
      let from = 0, to = Infinity;
      const q: Row = {};
      q.select = () => q;
      q.eq = (k: string, v: unknown) => { db.filters.push(`${table}.${k}=${v}`); rows = rows.filter((r) => r[k] === v); return q; };
      q.in = (k: string, v: unknown[]) => { db.filters.push(`${table}.${k} in ${v.join("|")}`); rows = rows.filter((r) => v.includes(r[k])); return q; };
      q.order = () => q;
      q.range = (a: number, b: number) => { from = a; to = b; return q; };
      q.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        if (db.fail === table) return Promise.resolve({ data: null, error: { message: `${table} read failed` }, count: null }).then(ok, bad);
        return Promise.resolve({ data: rows.slice(from, to + 1), error: null, count: db.noCount ? null : rows.length }).then(ok, bad);
      };
      return q;
    },
  },
}));
import { fetchVolunteerRoster } from "../lib/data";
import { buildRosterPrintHTML, canManageVolunteers, filterRoster, toRosterRows, type RosterPerson, type RosterRow } from "../lib/volunteerRoster";

const person = (id: string, first: string, last: string, o: Partial<RosterPerson> = {}): RosterPerson =>
  ({ id, first_name: first, last_name: last, phone: "555-0100", email: `${id}@example.test`, emergency_contact_name: "Pat Doe", emergency_contact_phone: "555-0199", date_added: "2026-06-01", role: "Volunteer", ...o });

beforeEach(() => Object.assign(db, {
  tables: {
    people: [person("P1", "Ann", "Zed"), person("P2", "Bo", "Able", { role: "Volunteer (Inactive)" }), person("P3", "Cy", "Adopter", { role: "Adopter" })],
    forms: [{ form_type: "volunteer_agreement", linked_person_id: "P1", linked_person_ids: null }, { form_type: "volunteer_confidentiality", linked_person_id: "P2", linked_person_ids: null }],
  },
  fail: "", noCount: false, filters: [],
}));

describe("who may open volunteer records", () => {
  it.each([
    ["Administrator", true],
    ["Auxiliary Officer / Volunteer Coordinator", true],
    ["Volunteer", false],
    ["Clinic Admin", false],
    ["Veterinarian", false],
    ["Officer", false],
    ["administrator", false],
    ["Administrator ", false],
    ["Volunteer Coordinator", false],
    ["Auxiliary Officer", false],
    ["", false],
  ])("%s → %s", (role, ok) => expect(canManageVolunteers({ role })).toBe(ok));
  it("no session is refused", () => { expect(canManageVolunteers(null)).toBe(false); expect(canManageVolunteers(undefined)).toBe(false); });
  it("a permission does not let anyone in", () => expect(canManageVolunteers({ role: "Veterinarian", permissions: ["all"] } as { role: string })).toBe(false));
});

describe("the gate covers every volunteer page", () => {
  const src = (f: string) => readFileSync(f, "utf8");
  it("the layout renders nothing until the role check passes", () => {
    const s = src("app/volunteers/layout.tsx");
    expect(s).toContain("canManageVolunteers(user)");
    expect(s).toMatch(/return allowed \? <>\{children\}<\/> : null;/);
  });
  it("the sidebar link uses the same gate, before any permission or demo check", () => {
    const s = src("components/layout/Sidebar.tsx");
    expect(s).toMatch(/href: "\/volunteers".*gate: canManageVolunteers/);
    expect(s).toMatch(/function canSee\(item: NavItem\): boolean \{\s+if \(item\.gate && !item\.gate\(user\)\) return false;/);
  });
  it("the gate is an exact role check, not a substring", () => {
    const gate = src("lib/volunteerRoster.ts").split("export const ACTIVE_VOLUNTEER_ROLE")[0];
    expect(gate).toContain("return hasRole(user, ...VOLUNTEER_MANAGER_ROLES);");
    expect(gate).not.toMatch(/\.(includes|startsWith|indexOf)\(|toLowerCase|hasPermission/);
  });
  it("approval copies the emergency contact", () => expect(src("app/volunteers/page.tsx")).toMatch(/role: "Volunteer",\s+emergency_contact_name: app\.emergency_contact_name,\s+emergency_contact_phone: app\.emergency_contact_phone,/));
});

describe("loading the roster", () => {
  it("reads only volunteer roles, and links releases by person", async () => {
    const { people, releaseOnFile } = await fetchVolunteerRoster();
    expect(people.map((p) => p.id).sort()).toEqual(["P1", "P2"]);
    expect([...releaseOnFile]).toEqual(["P1"]);
    expect(db.filters).toContain("people.role in Volunteer|Volunteer (Inactive)");
    expect(db.filters).toContain("forms.form_type=volunteer_agreement");
  });
  it("counts a release linked through linked_person_ids", async () => {
    db.tables.forms = [{ form_type: "volunteer_agreement", linked_person_id: null, linked_person_ids: ["P2"] }];
    expect([...(await fetchVolunteerRoster()).releaseOnFile]).toEqual(["P2"]);
  });
  it.each(["people", "forms"])("throws when %s cannot be read", async (t) => {
    db.fail = t;
    await expect(fetchVolunteerRoster()).rejects.toMatchObject({ message: `${t} read failed` });
  });
  it("throws when completeness cannot be confirmed", async () => {
    db.noCount = true;
    await expect(fetchVolunteerRoster()).rejects.toThrow("Could not confirm");
  });
  it("the page shows the error instead of an empty roster", () => {
    const s = readFileSync("app/volunteers/roster/page.tsx", "utf8");
    expect(s).toMatch(/catch \(e\) \{\s+setRows\(null\);\s+setLoadError\(errorMessage\(e\)\);/);
    expect(s).toContain("{loadError && (");
    expect(s).toContain("disabled={!canPrint}");
  });
});

describe("filters", () => {
  const rows: RosterRow[] = toRosterRows([
    person("A", "Mia", "Brown", { date_added: "2026-09-01" }),
    person("B", "Al", "adams", { date_added: "2026-05-05" }),
    person("C", "Zoe", "Clark", { date_added: undefined, role: "Volunteer (Inactive)" }),
  ], new Set(["B"]));
  it("active / inactive / all", () => {
    expect(filterRoster(rows, "active", "", "last_name").map((r) => r.id)).toEqual(["B", "A"]);
    expect(filterRoster(rows, "inactive", "", "last_name").map((r) => r.id)).toEqual(["C"]);
    expect(filterRoster(rows, "all", "", "last_name").map((r) => r.id)).toEqual(["B", "A", "C"]);
  });
  it("sorts by date added, undated last", () => expect(filterRoster(rows, "all", "", "added").map((r) => r.id)).toEqual(["B", "A", "C"]));
  it("searches first, last, and full name", () => {
    expect(filterRoster(rows, "all", "mia", "last_name").map((r) => r.id)).toEqual(["A"]);
    expect(filterRoster(rows, "all", "mia brown", "last_name").map((r) => r.id)).toEqual(["A"]);
    expect(filterRoster(rows, "all", "brown, mia", "last_name").map((r) => r.id)).toEqual(["A"]);
    expect(filterRoster(rows, "all", "nobody", "last_name")).toEqual([]);
  });
  it("release on file", () => expect(rows.map((r) => r.releaseOnFile)).toEqual([false, true, false]));
});

describe("print documents", () => {
  const rows = toRosterRows([person("A", "<b>Ann", "O'Neil & Co"), person("B", "Bo", "Able", { emergency_contact_name: undefined, emergency_contact_phone: undefined })], new Set(["A"]));
  const roster = buildRosterPrintHTML(rows, "roster", "12/04/2026, 3:00 PM", "Active volunteers");
  const signin = buildRosterPrintHTML(rows, "signin", "12/04/2026, 3:00 PM", "Active volunteers");
  it("is landscape, repeats the header, never splits a row, and counts pages", () => {
    for (const h of [roster, signin]) {
      expect(h).toContain("size: letter landscape");
      expect(h).toContain("thead { display: table-header-group; }");
      expect(h).toContain("break-inside: avoid");
      expect(h).toContain('content: "Page " counter(page) " of " counter(pages)');
      expect(h).toMatch(/html, body \{ background: #fff !important; color: #000 !important;/);
      expect(h).not.toMatch(/var\(--|data-theme|<button|<select|<input|<nav/);
    }
  });
  it("carries the agency title and print date in the repeating header", () => {
    expect(roster).toMatch(/<thead>\s*<tr class="title"><th colspan="7"><h1>Morgan County Animal Services — Volunteer Roster<\/h1><div class="meta">Printed 12\/04\/2026, 3:00 PM/);
  });
  it("roster has contact columns; the sign-in sheet drops them and adds blanks", () => {
    expect(roster).toContain("<th>Phone</th><th>Email</th><th>Emergency Contact</th>");
    expect(signin).not.toMatch(/Phone|Email|Emergency|555-01|@example\.test|Pat Doe/);
    expect(signin).toContain("<th>Date</th><th>Time In</th><th>Time Out</th><th>Initials</th>");
    expect(signin).toContain("Volunteer Sign-In Sheet");
  });
  it("escapes names", () => {
    expect(roster).toContain("O'Neil &amp; Co, &lt;b&gt;Ann");
    expect(roster).not.toContain("<b>Ann");
  });
});
