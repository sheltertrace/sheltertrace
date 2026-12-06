import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { hasRole, STAFF_ROLES } from "../lib/roles";
import { canCorrectRecords, canEditNarrative, canReprintReceipt } from "../lib/permissions";
import type { DepartureReceipt, NarrativeEntry, StaffAccount } from "../lib/types";
import { phantomRoles, rolesInCode } from "../scripts/check-roles.mjs";

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
}
const SOURCES = ["app", "components", "lib"].flatMap(files).map((f) => [f.replace(/\\/g, "/"), readFileSync(f, "utf8")] as const);

describe("staff roles", () => {
  it("are exactly the eight that exist in production", () => {
    expect([...STAFF_ROLES]).toEqual(["Administrator", "Animal Care Tech", "Auxiliary Officer / Volunteer Coordinator", "Clinic Admin", "Officer", "Vet Tech", "Veterinarian", "Volunteer"]);
  });
  it("CLAUDE.md lists the same roles", () => {
    expect(readFileSync("CLAUDE.md", "utf8")).toContain(STAFF_ROLES.join(", "));
  });
  it("match exactly, never by substring", () => {
    expect(hasRole({ role: "Clinic Admin" }, "Administrator")).toBe(false);
    expect(hasRole({ role: "Auxiliary Officer / Volunteer Coordinator" }, "Officer", "Volunteer")).toBe(false);
    expect(hasRole(null, "Administrator")).toBe(false);
  });
  it("a Clinic Admin has no administrator powers over records", () => {
    const u = { id: "c", username: "c", role: "Clinic Admin", permissions: [] } as unknown as StaffAccount;
    expect([canCorrectRecords(u), canEditNarrative(u, { officer: "X", author_id: "y" } as NarrativeEntry), canReprintReceipt(u, { officer_id: "y" } as DepartureReceipt)]).toEqual([false, false, false]);
  });

  // Roles that belonged to no account. "Admin" is also a common UI word, so it is
  // only an offence next to a role.
  it.each(["Shelter Manager", "Court Clerk", "Judge", "Front Desk", "Field Officer", "Dispatcher", "Adoption Counselor", "Supervisor", "City Clerk", "Receptionist", "Clinic Staff"])(
    "no code references the phantom role %s", (role) => {
      const hits = SOURCES.filter(([, s]) => s.includes(`"${role}"`) || s.includes(`'${role}'`)).map(([f]) => f);
      expect(hits).toEqual([]);
    });

  // Roles of people/parties on a record (Suspect, Owner, Volunteer contact...) are a different column.
  const PEOPLE = /\b(p|pt|l|lp|x|v|found|person|la|pc|party|link|existing|officer_id)\??\.role|lp\.role/;
  it("no staff role is compared as a raw string", () => {
    const raw = /\.role\b[^\n;]{0,40}?(===|!==|\.includes\(|\.startsWith\()\s*["'`(]|(user|account|staff|s|u|currentUser|officer)\??\.role\b[^\n;]{0,30}(===|!==|\.includes\()/;
    const hits = SOURCES.filter(([f]) => f !== "lib/roles.ts").flatMap(([f, s]) =>
      s.split("\n").map((l, i) => [f, i + 1, l.trim()] as const).filter(([, , l]) => raw.test(l) && !PEOPLE.test(l) && !l.includes(".toLowerCase().includes(q)") && !l.startsWith("//")));
    expect(hits.map((h) => h.join(":"))).toEqual([]);
  });
});

describe("scripts/check-roles.mjs", () => {
  it("reads the same list the app uses", () => { expect(rolesInCode(readFileSync("lib/roles.ts", "utf8"))).toEqual([...STAFF_ROLES]); });
  it("names a role no account has", () => { expect(phantomRoles(["Officer", "Judge"], ["Officer", "Officer"])).toEqual(["Judge"]); });
  it("runs before every build", () => { expect(JSON.parse(readFileSync("package.json", "utf8")).scripts.prebuild).toMatch(/^node scripts\/check-roles\.mjs( && |$)/); });

  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["scripts/check-roles.mjs"], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
  it("a production build that cannot check fails", () => { expect(run({ VERCEL_ENV: "production" }).status).toBe(1); });
  it("a local build without credentials warns", () => {
    const r = run({});
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/did NOT run/);
  });
  it("the emergency override excuses an unreachable database only", () => {
    expect(run({ VERCEL_ENV: "production", ROLE_CHECK_ALLOW_UNREACHABLE: "1" }).status).toBe(0);
  });
});
