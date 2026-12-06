import { describe, it, expect } from "vitest";
import path from "node:path";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { findViolations, programFor } from "../scripts/check-supabase-errors.mjs";

const root = path.resolve(__dirname, "..");
const fixtureRoot = path.join(__dirname, "fixtures", "supabase-errors");
const fixture = path.join(fixtureRoot, "lib", "sample.ts");

describe("unread Supabase errors are caught", () => {
  const found = findViolations(programFor(root, [fixture]), { base: fixtureRoot }) as { line: number; kind: string }[];
  const lines = readFileSync(fixture, "utf8").split("\n");
  const marked = (tag: string) => lines.map((l, i) => (l.includes(`// ${tag}`) ? i + 1 : 0)).filter(Boolean);

  it("reports every BAD line", () => expect(found.map((v) => v.line).sort((a, b) => a - b)).toEqual(marked("BAD")));
  it("reports no OK line", () => { for (const l of marked("OK")) expect(found.map((v) => v.line)).not.toContain(l); });
  it("names the kind", () => expect(new Set(found.map((v) => v.kind))).toEqual(new Set(["destructured without error", "result discarded"])));
});

describe("the build runs the check", () => {
  it("prebuild runs it after the role check", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.scripts.prebuild).toMatch(/check-roles\.mjs.*&&.*check-supabase-errors\.mjs/);
  });
  it("the shared client is typed, so the check can see its results", () => {
    expect(readFileSync(path.join(root, "lib/supabase.ts"), "utf8")).toMatch(/export const supabase: SupabaseClient = /);
  });
  it("the repository has no new violations", () => {
    const out = execFileSync(process.execPath, [path.join(root, "scripts/check-supabase-errors.mjs")], { cwd: root, encoding: "utf8" });
    expect(out).toMatch(/OK: no new unread Supabase errors/);
  });
});
