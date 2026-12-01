import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { bg, edge, fg } from "../lib/tone";

const css = readFileSync("app/globals.css", "utf8").replace(/\r\n/g, "\n");
const tokens = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
const light = tokens(/:root \{([\s\S]*?)\n\}/.exec(css)![1]);
const darkOnly = tokens(/\n\[data-theme="dark"\] \{([\s\S]*?)\n\}/.exec(css)![1]);
const dark: Record<string, string> = { ...light, ...darkOnly };

const lum = (hex: string) => {
  const h = hex.length === 4 ? hex.replace(/[^#]/g, "$&$&") : hex;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const SURFACES = ["bg", "surface", "surface-alt", "input-bg", "hover-bg", "th-bg", "btn-secondary-bg", "btn-secondary-hover"];
const TONES = ["neutral", "success", "warning", "danger", "info", "purple", "teal", "orange"];

// Their own fixed design; app/providers.tsx keeps them light.
const STANDALONE = /^app\/(page|layout|pricing\/|adopt-apply|foster-apply|volunteer-apply|volunteer-clock|available-animals|lost-found\/|report-concern|witness-statement\/|madison-pet-license|login|officer|field-status)|^components\/(demo|fieldIntake)\//;
const files = (readdirSync("app", { recursive: true }) as string[]).map((f) => `app/${f}`)
  .concat((readdirSync("components", { recursive: true }) as string[]).map((f) => `components/${f}`))
  .map((f) => f.replace(/\\/g, "/")).filter((f) => f.endsWith(".tsx"));

describe("dark tokens meet WCAG AA", () => {
  const text = ["text", "text-secondary", "text-muted", "teal", "d-heading", "d-danger-fg"];
  it.each(text.flatMap((t) => SURFACES.map((s) => [t, s])))("%s on %s is at least 4.5", (t, s) => {
    expect(ratio(dark[t], dark[s])).toBeGreaterThanOrEqual(4.5);
  });
  it.each(SURFACES)("control border on %s is at least 3", (s) => {
    expect(ratio(dark.border, dark[s])).toBeGreaterThanOrEqual(3);
  });
  it.each(TONES)("%s badge: text, muted text, border, and white on its fill", (t) => {
    expect(ratio(dark[`d-${t}-fg`], dark[`d-${t}-bg`])).toBeGreaterThanOrEqual(4.5);
    expect(ratio(dark[`d-${t}-fg`], dark.surface)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(dark["text-muted"], dark[`d-${t}-bg`])).toBeGreaterThanOrEqual(4.5);
    expect(ratio(dark.text, dark[`d-${t}-bg`])).toBeGreaterThanOrEqual(4.5);
    expect(ratio(dark[`d-${t}-edge`], dark.surface)).toBeGreaterThanOrEqual(3);
    expect(ratio("#ffffff", dark[`d-${t}-fill`])).toBeGreaterThanOrEqual(4.5);
  });
  it("navy headers and kennel cells", () => {
    for (const t of ["text-muted", "d-on-fill", "d-heading"]) expect(ratio(dark[t], dark["d-navy-fill"])).toBeGreaterThanOrEqual(4.5);
    for (const r of ["d-room-1", "d-room-2", "d-room-3", "d-success-bg"]) expect(ratio(dark["text-muted"], dark[r])).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#ffffff", dark["teal-fill"])).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#ffffff", dark["teal-fill-hover"])).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps the hierarchy and a visible card step", () => {
    const on = (t: string) => ratio(dark[t], dark.surface);
    expect(on("text")).toBeGreaterThan(on("text-secondary") + 1);
    expect(on("text-secondary")).toBeGreaterThan(on("text-muted") + 1);
    expect(ratio(dark.surface, dark.bg)).toBeGreaterThanOrEqual(1.25);
  });
});

describe("dark values stay out of light mode and print", () => {
  const print = [...css.matchAll(/@media print \{\n[\s\S]*?\n\}\n/g)].map((m) => m[0]).join("");
  const reset = tokens(print);
  it("no --d- token exists in light", () => {
    expect(Object.keys(light).filter((k) => k.startsWith("d-"))).toEqual([]);
  });
  it("print resets every dark token", () => {
    expect(Object.keys(darkOnly).filter((k) => !(k in reset))).toEqual([]);
    expect(Object.keys(darkOnly).filter((k) => k.startsWith("d-") && reset[k] !== "initial")).toEqual([]);
  });
  it("the helpers fall back to exactly the color they were given", () => {
    for (const c of ["#fff", "#f8fafc", "#0f2942", "#dc2626", "#16a34a", "#f59e0b", "#adb5bd", "#f0f0f0"]) {
      for (const f of [fg, bg, edge]) expect(f(c)!.replace(/^var\(--[\w-]+, (.*)\)$/, "$1")).toBe(c);
    }
    expect([fg(undefined), bg("transparent"), edge("var(--border)")]).toEqual([undefined, "transparent", "var(--border)"]);
  });
  it("every token a helper can return is defined in dark", () => {
    const hexes = ["00", "44", "88", "bb", "ff"].flatMap((r, _, a) => a.flatMap((g) => a.map((b) => `#${r}${g}${b}`)));
    for (const c of hexes.flatMap((h) => [h, `${h}20`])) for (const f of [fg, bg, edge]) {
      const m = /^var\(--([\w-]+),/.exec(f(c)!);
      if (m) expect(dark[m[1]], `${c} -> ${m[1]}`).toBeTruthy();
    }
  });
});

describe("components use tokens", () => {
  it("no undefined token is referenced", () => {
    const bad = files.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/var\(--([\w-]+)/g)].filter((m) => !dark[m[1]]).map((m) => `${f}: --${m[1]}`));
    expect(bad).toEqual([]);
  });
  it("no bare dark text, pale background or solid border color in a style on a staff screen", () => {
    const bad: string[] = [];
    for (const f of files.filter((x) => !STANDALONE.test(x))) {
      const sf = ts.createSourceFile(f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const check = (n: ts.Node, role: typeof fg) => {
        if (ts.isConditionalExpression(n)) { check(n.whenTrue, role); check(n.whenFalse, role); }
        else if (ts.isParenthesizedExpression(n)) check(n.expression, role);
        else if (ts.isStringLiteral(n) && role(n.text) !== n.text) bad.push(`${f}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${n.text}`);
      };
      const visit = (n: ts.Node, inStyle: boolean) => {
        if (ts.isJsxAttribute(n)) inStyle = n.name.getText() === "style";
        if (inStyle && ts.isPropertyAssignment(n)) {
          const k = n.name.getText();
          if (k === "color") check(n.initializer, fg);
          // White paper under signatures and ID photos is intentional.
          else if (/^background(Color)?$/.test(k) && !/SignaturePad|Crop\w*Modal/.test(f)) check(n.initializer, bg);
        }
        ts.forEachChild(n, (c) => visit(c, inStyle));
      };
      visit(sf, false);
    }
    expect(bad).toEqual([]);
  });
});
