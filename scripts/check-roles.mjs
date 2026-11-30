// Fails the build if any role the code knows about (lib/roles.ts) has no row in
// staff_accounts: a gate on such a role silently matches nobody. Reads only the
// role column. Runs as "prebuild"; locally without credentials it warns, but a
// production deploy that cannot check must not ship.
//
// ROLE_CHECK_ALLOW_UNREACHABLE=1 lets an emergency fix ship while the database
// is down. It never excuses a mismatch.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function rolesInCode(source) {
  const block = source.match(/STAFF_ROLES = \[([\s\S]*?)\] as const/);
  const roles = block ? [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
  if (roles.length === 0) throw new Error("Could not read STAFF_ROLES from lib/roles.ts");
  return roles;
}

export function phantomRoles(code, live) {
  const have = new Set(live);
  return code.filter((r) => !have.has(r));
}

async function main() {
  const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: key, VERCEL_ENV, NEXT_PUBLIC_IS_DEMO } = process.env;
  if (NEXT_PUBLIC_IS_DEMO === "true") { console.log("[check-roles] demo site: separate database, skipped."); return 0; }

  const code = rolesInCode(readFileSync(new URL("../lib/roles.ts", import.meta.url), "utf8"));
  const cannotCheck = (why) => {
    const strict = VERCEL_ENV === "production" && process.env.ROLE_CHECK_ALLOW_UNREACHABLE !== "1";
    console[strict ? "error" : "warn"](`[check-roles] ${strict ? "FAILED" : "WARNING"}: role check did NOT run: ${why}`);
    return strict ? 1 : 0;
  };
  if (!url || !key) return cannotCheck("Supabase environment variables are not set.");

  let live;
  try {
    const res = await fetch(`${url}/rest/v1/staff_accounts?select=role`, { headers: { apikey: key }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return cannotCheck(`HTTP ${res.status}`);
    live = (await res.json()).map((r) => r.role);
  } catch (e) { return cannotCheck(e.message); }
  if (live.length === 0) return cannotCheck("staff_accounts returned no rows (is it still readable with this key?)");

  const phantom = phantomRoles(code, live);
  if (phantom.length > 0) {
    console.error(`[check-roles] FAILED: no staff account has role: ${phantom.map((r) => `"${r}"`).join(", ")}.`);
    console.error("A permission gate on these matches nobody. Fix lib/roles.ts or the accounts.");
    return 1;
  }
  console.log(`[check-roles] OK: all ${code.length} roles in code exist in staff_accounts.`);
  const unknown = phantomRoles([...new Set(live)], code);
  if (unknown.length > 0) console.warn(`[check-roles] NOTE: roles in the database that no code knows about: ${unknown.join(", ")}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
