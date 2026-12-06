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
// Existing violations are listed in scripts/supabase-errors-baseline.json
// (count per file). A file may not gain violations, and a file not in the
// baseline may have none. Lowering a count is always allowed; run with
// --update to record the new, lower counts.
//
//   node scripts/check-supabase-errors.mjs            check
//   node scripts/check-supabase-errors.mjs --list     print every violation
//   node scripts/check-supabase-errors.mjs --update   rewrite the baseline (refuses to raise a count)
import ts from "typescript";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = path.join(root, "scripts", "supabase-errors-baseline.json");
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
      out.push({ file: rel, line: line + 1, kind, text: node.getText(sf).split("\n")[0].slice(0, 110) });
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

const countByFile = (vs) => vs.reduce((m, v) => ((m[v.file] = (m[v.file] || 0) + 1), m), {});

function main() {
  const args = new Set(process.argv.slice(2));
  const violations = findViolations(programFor(root));
  const counts = countByFile(violations);
  const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : {};

  if (args.has("--list")) for (const v of violations) console.log(`${v.file}:${v.line}  ${v.kind}  ${v.text}`);

  const over = Object.entries(counts).filter(([f, n]) => n > (baseline[f] || 0));
  if (args.has("--update")) {
    if (over.length && Object.keys(baseline).length) {
      console.error("[check-supabase-errors] refusing to raise the baseline for:", over.map(([f]) => f).join(", "));
      process.exit(1);
    }
    const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + "\n");
    console.log(`[check-supabase-errors] baseline written: ${violations.length} existing violations in ${Object.keys(sorted).length} files`);
    return;
  }
  if (over.length) {
    console.error("[check-supabase-errors] FAILED: a Supabase result's error is not read. Check `error` and show it to the user.");
    for (const [f] of over) for (const v of violations.filter((x) => x.file === f)) console.error(`  ${v.file}:${v.line}  ${v.kind}  ${v.text}`);
    console.error(`  (${over.map(([f, n]) => `${f}: ${n} now, ${baseline[f] || 0} allowed`).join("; ")})`);
    process.exit(1);
  }
  const lower = Object.entries(baseline).filter(([f, n]) => (counts[f] || 0) < n);
  console.log(`[check-supabase-errors] OK: no new unread Supabase errors (${violations.length} older ones remain in ${Object.keys(counts).length} files${lower.length ? `; ${lower.length} files improved, run with --update to lock that in` : ""}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
