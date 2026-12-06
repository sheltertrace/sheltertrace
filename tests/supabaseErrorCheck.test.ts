import { describe, it, expect, afterAll } from "vitest";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { compareToBaseline, findViolations, fingerprint, programFor } from "../scripts/check-supabase-errors.mjs";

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
  it("the repository matches its committed baseline exactly, and the count is printed", () => {
    const out = execFileSync(process.execPath, [path.join(root, "scripts/check-supabase-errors.mjs")], { cwd: root, encoding: "utf8" });
    expect(out).toMatch(/\d+ unread Supabase error\(s\) remain \(baseline \d+\)/);
    expect(out).toMatch(/OK: nothing new/);
  });
});

describe("the baseline is a per-violation ratchet", () => {
  const v = (file: string, code: string, line = 1, kind = "destructured without error") => ({ file, line, kind, code, text: code });
  const base = (...vs: ReturnType<typeof v>[]) => vs.map(fingerprint);

  it("unchanged code passes, even when it moves to another line", () => {
    expect(compareToBaseline([v("lib/a.ts", "{ data } = await x", 90)], base(v("lib/a.ts", "{ data } = await x", 10)))).toEqual({ added: [], fixed: [] });
  });
  it("a new violation is caught even if another in the same file was fixed", () => {
    const r = compareToBaseline([v("lib/a.ts", "{ data: b } = await y")], base(v("lib/a.ts", "{ data } = await x")));
    expect(r.added.map((x: { code: string }) => x.code)).toEqual(["{ data: b } = await y"]);
    expect(r.fixed).toEqual(["lib/a.ts | destructured without error | { data } = await x"]);
  });
  it("counts duplicates: a second copy of a baselined line is new", () => {
    const r = compareToBaseline([v("lib/a.ts", "{ data } = await x", 1), v("lib/a.ts", "{ data } = await x", 2)], base(v("lib/a.ts", "{ data } = await x")));
    expect(r.added).toHaveLength(1);
  });
  it("the same code in another file is new", () => {
    expect(compareToBaseline([v("lib/b.ts", "{ data } = await x")], base(v("lib/a.ts", "{ data } = await x"))).added).toHaveLength(1);
  });

  describe("the command, against a temporary baseline", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "sbe-"));
    const file = path.join(tmp, "baseline.json");
    const real: string[] = JSON.parse(readFileSync(path.join(root, "scripts/supabase-errors-baseline.json"), "utf8"));
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(root, "scripts/check-supabase-errors.mjs"), ...args],
      { cwd: root, encoding: "utf8", env: { ...process.env, SUPABASE_ERRORS_BASELINE: file } });
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    it("fails on a violation missing from the baseline, names it, and still prints the count", () => {
      writeFileSync(file, JSON.stringify(real.slice(1)));
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/FAILED: 1 new unread Supabase error/);
      expect(r.stdout).toMatch(new RegExp(`${real.length} unread Supabase error\\(s\\) remain \\(baseline ${real.length - 1}\\)`));
    });
    it("fails while a fixed violation is still listed, so it cannot come back", () => {
      writeFileSync(file, JSON.stringify([...real, "lib/gone.ts | result discarded | await supabase.from(\"x\").insert(y);"]));
      const r = run();
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/1 violation\(s\) were fixed but are still in the baseline/);
      expect(r.stderr).toMatch(/--update/);
    });
    it("--update removes fixed entries", () => {
      writeFileSync(file, JSON.stringify([...real, "lib/gone.ts | result discarded | await supabase.from(\"x\").insert(y);"]));
      expect(run("--update").status).toBe(0);
      expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(real.length);
      expect(run().status).toBe(0);
    });
    it("--update refuses to record a new violation", () => {
      writeFileSync(file, JSON.stringify(real.slice(1)));
      const r = run("--update");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/refusing to update/);
      expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(real.length - 1);
    });
    it("a missing baseline fails the build", () => {
      rmSync(file, { force: true });
      expect(run().status).toBe(1);
    });
  });
});
