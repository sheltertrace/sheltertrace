import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { FakeSupabase } from "./helpers/fakeSupabase";

const state = vi.hoisted(() => ({ fake: null as unknown, clients: [] as { url: string; key: string }[], mailFail: null as string | null, sent: [] as { subject: string }[] }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => { state.clients.push({ url, key }); return state.fake; },
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: async (m: { subject: string }) => (state.mailFail ? { data: null, error: { message: state.mailFail } } : (state.sent.push(m), { data: {}, error: null })) };
  },
}));

import { NextRequest } from "next/server";
import { POST as requestCode } from "../app/api/volunteer/request-code/route";
import { POST as verifyCode } from "../app/api/volunteer/verify-code/route";
import { GET as me } from "../app/api/volunteer/me/route";
import { POST as logout } from "../app/api/volunteer/logout/route";
import { POST as logoutAll } from "../app/api/volunteer/logout-all/route";
import { accountStatusMessage, CODE_SENT, loginErrorMessage, NETWORK_ERROR, NO_CODE_HELP, showsHours, UNAVAILABLE } from "../lib/volunteerLoginMessages";

let fake: FakeSupabase;
const root = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

const post = (url: string, body: unknown, cookie?: string) =>
  new NextRequest(`https://example.test${url}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4", ...(cookie ? { cookie } : {}) } });
const get = (url: string, cookie?: string) => new NextRequest(`https://example.test${url}`, { headers: cookie ? { cookie } : {} });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });

function seedVolunteer(status = "active") {
  fake.seed("volunteers", [{ id: "V-1", platform_customer_id: "c", email: "vera@example.com", first_name: "Vera", last_name: "Test", status, handling_level: 1, staff_notes: "secret", created_at: "x" }]);
}
function seedCode(code: string, o: Record<string, unknown> = {}) {
  const salt = "s";
  fake.seed("volunteer_login_codes", [{ id: "C-1", email: "vera@example.com", code_hash: createHash("sha256").update(`${code}:${salt}`).digest("hex"), salt, expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, locked_until: null, consumed_at: null, created_at: new Date().toISOString(), ...o }]);
}
function seedSession(token: string, o: Record<string, unknown> = {}) {
  fake.seed("volunteer_login_sessions", [{ id: "S-1", volunteer_id: "V-1", token_hash: createHash("sha256").update(token).digest("hex"), expires_at: new Date(Date.now() + 60_000).toISOString(), created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), revoked_at: null, ...o }]);
}

beforeEach(() => {
  fake = new FakeSupabase();
  Object.assign(state, { fake, clients: [], mailFail: null, sent: [] });
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
  process.env.RESEND_API_KEY = "test";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("routes", () => {
  it("use the service-role key, never the public key", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "public";
    await requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" }));
    expect(state.clients.map((c) => c.key)).toEqual(["service-role"]);
  });
  it.each([
    ["request-code", () => requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" }))],
    ["verify-code", () => verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" }))],
    ["me", () => me(get("/api/volunteer/me", "v_session=tok"))],
  ] as const)("%s answers 503 unavailable when the service-role key is missing (no fallback)", async (_, call) => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(await json(await call())).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
    expect(state.clients).toHaveLength(0);
  });
  it("me with no session cookie is simply signed out, without touching the database", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect((await me(get("/api/volunteer/me"))).status).toBe(401);
    expect(state.clients).toHaveLength(0);
  });
  it("logout clears the cookie but reports 503 when the session cannot be ended", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const r = await logout(post("/api/volunteer/logout", {}, "v_session=tok"));
    expect(r.status).toBe(503);
    expect(r.headers.get("set-cookie")).toMatch(/v_session=;.*Max-Age=0/i);
  });
  it.each([
    ["request-code", () => requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" }))],
    ["verify-code", () => verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" }))],
    ["me", () => me(get("/api/volunteer/me", "v_session=tok"))],
  ] as const)("%s answers 503 when the database refuses", async (_, call) => {
    seedVolunteer(); seedSession("tok");
    for (const t of ["volunteers", "volunteer_login_codes", "volunteer_login_sessions"]) fake.failing.set(t, "permission denied");
    expect(await json(await call())).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
  });

  it("request-code: 200 for any well-formed address, 400 for a malformed one, 502 when email fails, 429 when rate limited", async () => {
    seedVolunteer();
    expect((await json(await requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" })))).status).toBe(200);
    expect(await json(await requestCode(post("/api/volunteer/request-code", { email: "nobody@example.com" })))).toEqual({ status: 200, body: { ok: true } });
    expect((await json(await requestCode(post("/api/volunteer/request-code", { email: "not an email" })))).body.error).toBe("invalid_email");
    expect((await requestCode(post("/api/volunteer/request-code", "{"))).status).toBe(400);
    state.mailFail = "refused";
    expect(await json(await requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" })))).toEqual({ status: 502, body: { ok: false, error: "email_failed" } });
    state.mailFail = null;
    for (let i = 0; i < 8; i++) await requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" }));
    const limited = await json(await requestCode(post("/api/volunteer/request-code", { email: "vera@example.com" })));
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("rate_limited");
  });

  it("verify-code: 200 with an httpOnly secure cookie; 401 invalid/expired; 403 rejected; 429 locked", async () => {
    seedVolunteer(); seedCode("123456");
    const bad = await json(await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "000000" })));
    expect(bad).toEqual({ status: 401, body: { ok: false, error: "invalid" } });
    const good = await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" }));
    expect(good.status).toBe(200);
    expect(good.headers.get("set-cookie")).toMatch(/v_session=.+;.*HttpOnly/i);
    expect(good.headers.get("set-cookie")).toMatch(/Secure/i);
    expect(JSON.stringify(await good.json())).not.toContain("secret");

    seedCode("123456", { expires_at: new Date(Date.now() - 1000).toISOString() });
    expect((await json(await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" })))).body.error).toBe("expired");

    seedCode("123456", { locked_until: new Date(Date.now() + 60_000).toISOString() });
    const locked = await json(await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" })));
    expect(locked.status).toBe(429);
    expect(locked.body.retry_after_seconds).toBeGreaterThan(0);

    seedCode("123456"); fake.rows("volunteers")[0].status = "rejected";
    expect(await json(await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" })))).toEqual({ status: 403, body: { ok: false, error: "no_access" } });

    seedCode("123456"); fake.rows("volunteers")[0].status = "inactive";
    expect((await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" }))).status).toBe(200);
  });

  it("verify-code: the cookie lasts 30 days, as the session row does", async () => {
    seedVolunteer(); seedCode("123456");
    const r = await verifyCode(post("/api/volunteer/verify-code", { email: "vera@example.com", code: "123456" }));
    const maxAge = Number(/Max-Age=(\d+)/i.exec(r.headers.get("set-cookie") || "")?.[1]);
    expect(maxAge).toBeGreaterThan(30 * 86400 - 5);
    expect(maxAge).toBeLessThanOrEqual(30 * 86400);
    const expires = new Date(fake.rows("volunteer_login_sessions")[0].expires_at as string).getTime();
    expect(Math.abs(expires - (Date.now() + maxAge * 1000))).toBeLessThan(5000);
  });

  it("me: a use more than a day after the last renewal extends the session and re-sends the cookie; a same-day use does not", async () => {
    seedVolunteer();
    seedSession("tok", { last_seen_at: new Date(Date.now() - 2 * 86400_000).toISOString(), expires_at: new Date(Date.now() + 28 * 86400_000).toISOString() });
    const renewed = await me(get("/api/volunteer/me", "v_session=tok"));
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get("set-cookie")).toMatch(/v_session=tok;.*Max-Age=259\d{4}/i);
    expect(new Date(fake.rows("volunteer_login_sessions")[0].expires_at as string).getTime()).toBeGreaterThan(Date.now() + 29.9 * 86400_000);

    const sameDay = await me(get("/api/volunteer/me", "v_session=tok"));
    expect(sameDay.status).toBe(200);
    expect(sameDay.headers.get("set-cookie")).toBeNull();
  });

  it("me: says whether the volunteer may clock in", async () => {
    seedVolunteer("inactive"); seedSession("tok");
    expect((await json(await me(get("/api/volunteer/me", "v_session=tok")))).body).toMatchObject({ ok: true, volunteer: { status: "inactive" }, can_clock_in: false });
    seedVolunteer("active");
    expect((await json(await me(get("/api/volunteer/me", "v_session=tok")))).body).toMatchObject({ can_clock_in: true });
    seedVolunteer("rejected");
    expect((await me(get("/api/volunteer/me", "v_session=tok"))).status).toBe(401);
  });

  it("logout-all ends every session of the volunteer and clears this device's cookie", async () => {
    seedVolunteer();
    const h = (t: string) => createHash("sha256").update(t).digest("hex");
    const live = { expires_at: new Date(Date.now() + 86400_000).toISOString(), created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), revoked_at: null };
    fake.seed("volunteer_login_sessions", [
      { id: "S-1", volunteer_id: "V-1", token_hash: h("phone"), ...live },
      { id: "S-2", volunteer_id: "V-1", token_hash: h("lost-phone"), ...live },
    ]);
    const r = await logoutAll(post("/api/volunteer/logout-all", {}, "v_session=phone"));
    expect(await json(r)).toEqual({ status: 200, body: { ok: true, ended: 2 } });
    expect(r.headers.get("set-cookie")).toMatch(/v_session=;.*Max-Age=0/i);
    expect((await me(get("/api/volunteer/me", "v_session=lost-phone"))).status).toBe(401);
    expect((await me(get("/api/volunteer/me", "v_session=phone"))).status).toBe(401);
  });

  it("logout-all: 401 without a session; 503 (and the cookie kept) when the sessions cannot be ended", async () => {
    expect((await logoutAll(post("/api/volunteer/logout-all", {}))).status).toBe(401);
    seedVolunteer(); seedSession("tok");
    fake.failing.set("volunteer_login_sessions", "boom");
    const r = await logoutAll(post("/api/volunteer/logout-all", {}, "v_session=tok"));
    expect(r.status).toBe(503);
    expect(r.headers.get("set-cookie")).toBeNull();
  });

  it("me: 401 without a session; the volunteer and announcements with one; a failed announcements read is reported", async () => {
    expect((await me(get("/api/volunteer/me"))).status).toBe(401);
    seedVolunteer(); seedSession("tok");
    fake.seed("shelter_config", [{ id: 5, config_data: { text: "Bring water" } }]);
    const ok = await json(await me(get("/api/volunteer/me", "v_session=tok")));
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, volunteer: { first_name: "Vera", status: "active" }, announcements: "Bring water", announcements_error: false });
    expect(JSON.stringify(ok.body)).not.toContain("secret");
    fake.failing.set("shelter_config", "boom");
    expect((await json(await me(get("/api/volunteer/me", "v_session=tok")))).body).toMatchObject({ ok: true, announcements: null, announcements_error: true });
  });
});

describe("what the volunteer is told", () => {
  const msg = loginErrorMessage;
  it("every failure has its own message", () => {
    expect(msg("request", { status: 0 })).toBe(NETWORK_ERROR);
    expect(msg("request", { status: 503, body: { error: "unavailable" } })).toBe(UNAVAILABLE);
    expect(msg("request", { status: 400, body: { error: "invalid_email" } })).toMatch(/doesn't look like an email/);
    expect(msg("request", { status: 429, body: { error: "rate_limited", retry_after_seconds: 3600 } })).toMatch(/wait 60 minutes/);
    expect(msg("request", { status: 502, body: { error: "email_failed" } })).toMatch(/couldn't send the email/);
    expect(msg("verify", { status: 401, body: { error: "invalid" } })).toMatch(/code isn't right/);
    expect(msg("verify", { status: 401, body: { error: "expired" } })).toMatch(/expired\. Request a new code/);
    expect(msg("verify", { status: 429, body: { error: "locked", retry_after_seconds: 900 } })).toMatch(/Too many wrong attempts.*15 minutes/);
    expect(msg("verify", { status: 403, body: { error: "no_access" } })).toMatch(/can't be used to sign in/);
    expect(msg("session", { status: 503, body: { error: "unavailable" } })).toBe(UNAVAILABLE);
    expect(msg("logout", { status: 503, body: { error: "unavailable" } })).toMatch(/couldn't confirm/);
    expect(msg("verify", { status: 500, body: null })).toMatch(/error 500/);
  });
  it("success and a plain signed-out state are not errors", () => {
    expect(msg("request", { status: 200, body: { ok: true } })).toBeNull();
    expect(msg("verify", { status: 200, body: { ok: true } })).toBeNull();
    expect(msg("session", { status: 401, body: { ok: false } })).toBeNull();
  });
  it("account states after sign-in", () => {
    expect(accountStatusMessage("active")).toBeNull();
    expect(accountStatusMessage("pending")).toMatch(/waiting for approval/);
    expect(accountStatusMessage("inactive")).toMatch(/inactive, so you can't clock in.*hours are below/);
    expect(accountStatusMessage("rejected")).toMatch(/can't use the volunteer portal/);
    expect(showsHours("active")).toBe(true);
    expect(showsHours("inactive")).toBe(true);
    expect(showsHours("pending")).toBe(false);
    expect(showsHours("rejected")).toBe(false);
  });
  it("nothing on the public page says whether an address is on file", () => {
    const all = [CODE_SENT("x@example.com"), NO_CODE_HELP, UNAVAILABLE, NETWORK_ERROR,
      ...(["invalid_email", "rate_limited", "email_failed"] as const).map((e) => msg("request", { status: 400, body: { error: e } })),
      ...(["invalid", "expired", "locked"] as const).map((e) => msg("verify", { status: 401, body: { error: e } }))].join(" ");
    expect(all).not.toMatch(/not found|no account|isn't registered|not registered|does not exist|doesn't exist|unknown email/i);
  });
});

describe("the browser never touches volunteer tables", () => {
  const files = (() => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, e.name);
        if (e.isDirectory()) walk(rel); else if (/\.tsx?$/.test(e.name)) out.push(rel);
      }
    };
    ["app", "components", "lib"].forEach(walk);
    return out;
  })();
  const LOCKED = ["volunteers", "volunteer_settings", "volunteer_handling_levels", "volunteer_programs", "volunteer_onboarding_progress", "waiver_versions", "waiver_signatures", "volunteer_shifts", "animal_volunteer_activities", "animal_volunteer_photos", "volunteer_login_codes", "volunteer_login_sessions"];
  const SERVER = new Set(["lib/volunteerAuth.ts", "lib/volunteerServer.ts", "lib/volunteerShifts.ts", "lib/volunteerPortalAccess.ts"]);

  it("only server code queries the locked volunteer tables", () => {
    const re = new RegExp(`from\\(\\s*["'\`](${LOCKED.join("|")})["'\`]`);
    const users = files.filter((f) => re.test(read(f)));
    expect(users.filter((f) => !SERVER.has(f) && !f.startsWith("app/api/volunteer/"))).toEqual([]);
  });
  it("no client component imports the server modules", () => {
    const client = files.filter((f) => /^\s*["']use client["']/.test(read(f)));
    expect(client.filter((f) => /from\s+["'][^"']*(volunteerAuth|volunteerServer|volunteerShifts|volunteerPortalAccess)["']/.test(read(f)))).toEqual([]);
  });
  it("the portal page has no Supabase client and no PID lookup", () => {
    const s = read("app/volunteer/page.tsx");
    expect(s).not.toMatch(/from\s+["'][^"']*(supabase|lib\/data|lib\/auth)["']/);
    expect(s).not.toMatch(/\bpid\b|Volunteer ID|lastName|lookupPersonForKiosk|fetchPersonByPid/i);
    for (const route of ["request-code", "verify-code", "me", "logout"]) expect(s).toContain(`/api/volunteer/${route}`);
  });
  it("fetchPersonByPid is gone", () => {
    expect(files.filter((f) => read(f).includes("fetchPersonByPid"))).toEqual([]);
  });
  it("routes have no fallback to the public key", () => {
    for (const r of ["request-code", "verify-code", "me", "logout"]) expect(read(`app/api/volunteer/${r}/route.ts`)).not.toMatch(/ANON_KEY|createClient/);
    expect(read("lib/volunteerServer.ts")).not.toMatch(/ANON_KEY/);
  });
});

describe("installable apps: each links only its own manifest", () => {
  const manifest = (f: string) => JSON.parse(read(f)) as Record<string, unknown> & { icons: { src: string; sizes: string; purpose: string }[]; shortcuts?: unknown };

  it("the officer manifest is scoped to /officer-app and linked only from the officer app", () => {
    const m = manifest("public/manifest.json");
    expect(m).toMatchObject({ id: "/officer-app", start_url: "/officer-app", scope: "/officer-app" });
    expect(read("app/layout.tsx")).not.toMatch(/^\s*manifest\s*:/m); // a metadata key, not the comment explaining its absence
    expect(read("app/officer-app/layout.tsx")).toMatch(/manifest:\s*"\/manifest\.json"/);
  });

  it("the volunteer manifest: own id and scope, standalone, green, the four icons, no shortcuts", () => {
    const m = manifest("public/volunteer.webmanifest");
    expect(m).toMatchObject({
      id: "/volunteer", start_url: "/volunteer", scope: "/volunteer", display: "standalone", orientation: "portrait",
      name: "ShelterTrace Volunteer", short_name: "Volunteer", theme_color: "#16a34a", background_color: "#16a34a",
    });
    expect(m.shortcuts).toBeUndefined();
    expect(m.icons).toEqual([
      { src: "/volunteer-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/volunteer-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/volunteer-icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
  });

  it("every icon declared is a PNG of exactly the declared size", () => {
    const png = (src: string) => readFileSync(path.join(root, "public", src));
    const icons = [...manifest("public/volunteer.webmanifest").icons, { src: "/apple-touch-icon-180.png", sizes: "180x180" }];
    for (const i of icons) {
      const b = png(i.src);
      expect(b.subarray(1, 4).toString(), i.src).toBe("PNG");
      expect(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`, i.src).toBe(i.sizes);
    }
  });

  it("the volunteer layout is a server component linking the volunteer manifest and apple icon", () => {
    const s = read("app/volunteer/layout.tsx");
    expect(s).not.toMatch(/^\s*["']use client["']/);
    expect(s).toMatch(/manifest:\s*"\/volunteer\.webmanifest"/);
    expect(s).toMatch(/apple-touch-icon-180\.png/);
    expect(s).toMatch(/title:\s*"Volunteer"/);
  });

  it("the volunteer portal registers no service worker (sw.js falls back to /officer-app)", () => {
    for (const f of ["app/volunteer/page.tsx", "app/volunteer/HoursPanel.tsx", "app/volunteer/layout.tsx"]) {
      expect(read(f), f).not.toMatch(/navigator\s*\.\s*serviceWorker|serviceWorker\s*\.\s*register/);
    }
  });
});
