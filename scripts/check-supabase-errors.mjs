// Fails the build when a Supabase result's error can be silently lost:
//
//   1. destructured without `error`:      const { data } = await supabase.from(...)...
//                                          .then(({ data }) => ...)
//   2. awaited and thrown away:            await supabase.from("x").insert(row);
//
// Detection is by TYPE, not by variable name: the value must be a Supabase
// response (its `error` property is declared in an @supabase package), so it
// catches supabase, supabasePublic, db, or any other client name.
//
// A ratchet. Every existing violation is listed, one entry each, in the
// committed scripts/supabase-errors-baseline.json. The build fails on:
//   - any violation not in the baseline (new code may not add one), and
//   - any baseline entry that no longer exists (a fixed violation must be
//     removed with --update, so it can never come back).
// Every run prints how many remain.
//
//   node scripts/check-supabase-errors.mjs            check (runs in prebuild)
//   node scripts/check-supabase-errors.mjs --list     print every violation with its line
//   node scripts/check-supabase-errors.mjs --update   remove fixed entries (refuses while anything is new)
//   node scripts/check-supabase-errors.mjs --init     create the baseline when none exists
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The override exists for the tests, which run the real command against a temporary baseline.
const BASELINE = process.env.SUPABASE_ERRORS_BASELINE || path.join(root, "scripts", "supabase-errors-baseline.json");
const SCAN = /^(app|components|lib)\//;

export function findViolations(program, { base = root, scan = SCAN } = {}) {
  const checker = program.getTypeChecker();
  const out = [];

  const isSupabaseResult = (type) => {
    const parts = type.isUnion() ? type.types : [type];
    return parts.some((t) => {
      const err = t.getProperty("error");
      return !!err && !!t.getProperty("data") &&
        (err.declarations || []).some((d) => /[\\/]@supabase[\\/]/.test(d.getSourceFile().fileName));
    });
  };
  const readsError = (pattern) => pattern.elements.some((el) =>
    el.dotDotDotToken || (el.propertyName ?? el.name).getText() === "error");

  for (const sf of program.getSourceFiles()) {
    const rel = path.relative(base, sf.fileName).replace(/\\/g, "/");
    if (!scan.test(rel) || sf.isDeclarationFile) continue;
    const report = (node, kind) => {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const full = node.getText(sf);
      out.push({ file: rel, line: line + 1, kind, text: full.split("\n")[0].slice(0, 110), code: full.replace(/\s+/g, " ").trim() });
    };
    const visit = (node) => {
      // const { data } = await ...   /   const { data } = ...
      if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)
          && !readsError(node.name) && isSupabaseResult(checker.getTypeAtLocation(node.initializer))) {
        report(node, "destructured without error");
      }
      // .then(({ data }) => ...)  and other callbacks receiving a Supabase result
      if (ts.isParameter(node) && ts.isObjectBindingPattern(node.name) && !readsError(node.name)
          && isSupabaseResult(checker.getTypeAtLocation(node))) {
        report(node, "destructured without error");
      }
      // await supabase.from("x").insert(...);   (result thrown away)
      if (ts.isExpressionStatement(node) && ts.isAwaitExpression(node.expression)
          && isSupabaseResult(checker.getTypeAtLocation(node.expression))) {
        report(node, "result discarded");
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

export function programFor(rootDir, fileNames) {
  const cfgPath = path.join(rootDir, "tsconfig.json");
  const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, rootDir);
  return ts.createProgram(fileNames ?? parsed.fileNames, { ...parsed.options, noEmit: true });
}

// A violation's identity: file + kind + the offending code with whitespace
// collapsed. Line numbers are left out, so code moving up or down a file is
// still the same violation; changing the offending code itself makes it new.
export const fingerprint = (v) => `${v.file} | ${v.kind} | ${v.code}`;

/**
 * Compares current violations with the baseline as multisets (the same code can
 * legitimately appear twice in a file).
 *   added: present now, not in the baseline  -> fails the build
 *   fixed: in the baseline, no longer present -> fails the build until removed,
 *          so a fixed violation can never quietly come back
 */
export function compareToBaseline(current, baseline) {
  const left = new Map();
  for (const fp of baseline) left.set(fp, (left.get(fp) || 0) + 1);
  const added = [];
  for (const v of current) {
    const fp = fingerprint(v);
    if (left.get(fp)) left.set(fp, left.get(fp) - 1);
    else added.push(v);
  }
  const fixed = [...left].flatMap(([fp, n]) => Array(n).fill(fp));
  return { added, fixed };
}

const readBaseline = () => (fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : null);
const writeBaseline = (violations) =>
  fs.writeFileSync(BASELINE, JSON.stringify(violations.map(fingerprint).sort(), null, 2) + "\n");

function main() {
  const args = new Set(process.argv.slice(2));
  const violations = findViolations(programFor(root));
  const baseline = readBaseline();
  const tag = "[check-supabase-errors]";

  if (args.has("--list")) for (const v of violations) console.log(`${v.file}:${v.line}  ${v.kind}  ${v.text}`);

  if (args.has("--init")) {
    if (baseline) { console.error(`${tag} a baseline already exists; use --update.`); process.exit(1); }
    writeBaseline(violations);
    console.log(`${tag} baseline created: ${violations.length} existing violations.`);
    return;
  }
  if (!baseline) {
    console.error(`${tag} FAILED: ${path.relative(root, BASELINE)} is missing. It must be committed.`);
    process.exit(1);
  }

  const { added, fixed } = compareToBaseline(violations, baseline);

  if (args.has("--update")) {
    // Removes fixed violations. Never adds: a new violation has to be fixed, not recorded.
    if (added.length) {
      console.error(`${tag} refusing to update: ${added.length} new violation(s) must be fixed first:`);
      for (const v of added) console.error(`  ${v.file}:${v.line}  ${v.kind}  ${v.text}`);
      process.exit(1);
    }
    writeBaseline(violations);
    console.log(`${tag} baseline updated: ${fixed.length} fixed violation(s) removed, ${violations.length} remaining.`);
    return;
  }

  let failed = false;
  if (added.length) {
    failed = true;
    console.error(`${tag} FAILED: ${added.length} new unread Supabase error(s). Read \`error\` and show it to the user:`);
    for (const v of added) console.error(`  ${v.file}:${v.line}  ${v.kind}  ${v.text}`);
  }
  if (fixed.length) {
    failed = true;
    console.error(`${tag} FAILED: ${fixed.length} violation(s) were fixed but are still in the baseline, which would let them come back.`);
    for (const fp of fixed) console.error(`  ${fp.slice(0, 160)}`);
    console.error(`  Remove them: node scripts/check-supabase-errors.mjs --update, then commit ${path.relative(root, BASELINE).replace(/\\/g, "/")}.`);
  }
  console.log(`${tag} ${violations.length} unread Supabase error(s) remain (baseline ${baseline.length}).`);
  if (failed) process.exit(1);
  console.log(`${tag} OK: nothing new.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
