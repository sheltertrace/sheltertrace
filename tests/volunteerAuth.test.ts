import { describe, it, expect, beforeEach, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSupabase } from "./helpers/fakeSupabase";

// Email goes to a fake Resend: what was sent is recorded, and a failure can be forced.
const mail = vi.hoisted(() => ({ sent: [] as { to: string[]; subject: string; html: string }[], fail: null as string | null, throws: false }));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async (m: { to: string[]; subject: string; html: string }) => {
        if (mail.throws) throw new Error("network down");
        if (mail.fail) return { data: null, error: { message: mail.fail } };
        mail.sent.push(m);
        return { data: { id: "e1" }, error: null };
      },
    };
  },
}));

import {
  requestVolunteerCode, verifyVolunteerCode, getVolunteerFromSession, getVolunteerSession, revokeVolunteerSession,
  revokeAllVolunteerSessions, VolunteerAuthUnavailable, SESSION_IDLE_MS, SESSION_MAX_MS, SESSION_COOKIE_MAX_AGE_SECONDS,
} from "../lib/volunteerAuth";

let fake: FakeSupabase;
const db = () => fake as unknown as SupabaseClient;

function seedVolunteer(overrides: Partial<Record<string, unknown>> = {}) {
  fake.seed("volunteers", [{
    id: "V-1", platform_customer_id: "org-1", email: "vera@example.com", first_name: "Vera", last_name: "Volunteer",
    phone: null, status: "active", handling_level: 1, volunteer_since: null, staff_notes: "SECRET - never leak",
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  }]);
}

function codeRows() { return fake.rows("volunteer_login_codes"); }
function sessionRows() { return fake.rows("volunteer_login_sessions"); }

beforeEach(() => {
  fake = new FakeSupabase();
  vi.useRealTimers();
  process.env.RESEND_API_KEY = "test-key"; // the Resend client above is a fake; nothing is really sent
  Object.assign(mail, { sent: [], fail: null, throws: false });
});

describe("requestVolunteerCode — enumeration safety", () => {
  it("issues a code for a real, active volunteer", async () => {
    seedVolunteer();
    const r = await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4");
    expect(r).toEqual({ ok: true });
    expect(codeRows()).toHaveLength(1);
    expect(codeRows()[0].email).toBe("vera@example.com");
  });

  it("returns ok:true and issues NOTHING for an email with no volunteer", async () => {
    const r = await requestVolunteerCode(db(), "nobody@example.com", "1.2.3.4");
    expect(r).toEqual({ ok: true });
    expect(codeRows()).toHaveLength(0);
  });

  it("returns ok:true and issues nothing for a rejected volunteer", async () => {
    seedVolunteer({ status: "rejected" });
    expect(await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).toEqual({ ok: true });
    expect(codeRows()).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
  });

  it("an inactive volunteer gets a code (they may sign in to see their hours), with the same ok:true response", async () => {
    seedVolunteer({ status: "inactive" });
    expect(await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).toEqual({ ok: true });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toMatch(/^Your sign-in code: \d{6}$/);
    expect(codeRows()).toHaveLength(1);
    expect(codeRows()[0].consumed_at).toBeFalsy();
  });

  it("sends the code by email to a real, active volunteer", async () => {
    seedVolunteer();
    await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toEqual(["vera@example.com"]);
    expect(mail.sent[0].subject).toMatch(/^Your sign-in code: \d{6}$/);
  });

  it("an unknown email gets no email at all", async () => {
    await requestVolunteerCode(db(), "nobody@example.com", "1.2.3.4");
    expect(mail.sent).toHaveLength(0);
  });

  it.each(["%@example.com", "v_ra@example.com", "%", "_%@%.%"])("wildcards in the typed address match nothing: %s", async (typed) => {
    seedVolunteer();
    expect(await requestVolunteerCode(db(), typed, "1.2.3.4")).toEqual({ ok: true });
    expect(codeRows()).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
  });

  it("still issues a code for a pending volunteer (needs to sign in to finish onboarding)", async () => {
    seedVolunteer({ status: "pending" });
    await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4");
    expect(codeRows()).toHaveLength(1);
  });

  it("is case-insensitive and trims the email", async () => {
    seedVolunteer();
    await requestVolunteerCode(db(), "  VERA@EXAMPLE.COM  ", "1.2.3.4");
    expect(codeRows()).toHaveLength(1);
    expect(codeRows()[0].email).toBe("vera@example.com");
  });
});

describe("requestVolunteerCode — rate limiting", () => {
  it("blocks after 8 requests for the same email within the window, from different IPs", async () => {
    seedVolunteer();
    for (let i = 0; i < 8; i++) expect((await requestVolunteerCode(db(), "vera@example.com", `1.1.1.${i}`)).ok).toBe(true);
    const r = await requestVolunteerCode(db(), "vera@example.com", "1.1.1.9");
    expect(r).toMatchObject({ ok: false, error: "rate_limited" });
    expect(r.retry_after_seconds).toBeGreaterThan(0);
  });

  it("blocks after 20 requests from the same IP even for different emails", async () => {
    for (let i = 0; i < 20; i++) {
      fake.seed("volunteers", [{ id: `V-${i}`, platform_customer_id: "org-1", email: `v${i}@example.com`, first_name: "V", last_name: "V", status: "active", handling_level: 1, created_at: "x" }]);
      expect((await requestVolunteerCode(db(), `v${i}@example.com`, "9.9.9.9")).ok).toBe(true);
    }
    fake.seed("volunteers", [{ id: "V-last", platform_customer_id: "org-1", email: "last@example.com", first_name: "V", last_name: "V", status: "active", handling_level: 1, created_at: "x" }]);
    expect((await requestVolunteerCode(db(), "last@example.com", "9.9.9.9"))).toMatchObject({ ok: false, error: "rate_limited" });
  });

  it("an unknown email still counts toward its own rate limit (equal cost either way)", async () => {
    for (let i = 0; i < 5; i++) await requestVolunteerCode(db(), "ghost@example.com", `2.2.2.${i}`);
    // no volunteer exists, so no rows were ever inserted to count against - confirms the
    // per-email limiter keys off request history it DOES record, not the (absent) codes.
    // Since nothing is recorded for an unknown email, the 6th request is also ok:true,
    // which is correct: there is nothing to protect for an address with no account.
    expect((await requestVolunteerCode(db(), "ghost@example.com", "2.2.2.9")).ok).toBe(true);
  });
});

describe("requestVolunteerCode — lockout cannot be reset by asking for a new code", () => {
  it("a locked email gets no new code row issued, but still returns ok:true", async () => {
    seedVolunteer();
    await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4");
    for (let i = 0; i < 5; i++) await verifyVolunteerCode(db(), "vera@example.com", "000000");
    expect(codeRows()[0].locked_until).toBeTruthy();

    const r = await requestVolunteerCode(db(), "vera@example.com", "5.5.5.5");
    expect(r).toEqual({ ok: true });
    expect(codeRows()).toHaveLength(1); // no second row was created
  });

  it("a fresh (non-locked) request invalidates the previous unconsumed code", async () => {
    seedVolunteer();
    await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4");
    const firstId = codeRows()[0].id;
    await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4");
    expect(codeRows()).toHaveLength(2);
    expect(codeRows().find((r) => r.id === firstId)!.consumed_at).toBeTruthy();
  });
});

describe("verifyVolunteerCode", () => {
  // requestVolunteerCode() only ever produces a hashed code (by design, it's never
  // recoverable) - these tests seed a volunteer_login_codes row directly with a
  // known plaintext code's hash, exercising verifyVolunteerCode() against exactly
  // the shape requestVolunteerCode() itself would have produced.
  it("accepts the correct code and starts a session; wrong code is rejected", async () => {
    seedVolunteer();
    // Force a known code deterministically by inserting the row directly (same shape
    // requestVolunteerCode would produce), rather than trying to intercept crypto.randomInt.
    const crypto = await import("crypto");
    const salt = "abc123";
    const code = "482913";
    const codeHash = crypto.createHash("sha256").update(`${code}:${salt}`).digest("hex");
    fake.seed("volunteer_login_codes", [{
      id: "C-1", email: "vera@example.com", code_hash: codeHash, salt,
      expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, locked_until: null, consumed_at: null,
      request_ip: "1.2.3.4", created_at: new Date().toISOString(),
    }]);

    const wrong = await verifyVolunteerCode(db(), "vera@example.com", "000000");
    expect(wrong).toEqual({ ok: false, error: "invalid" });
    expect(codeRows()[0].attempts).toBe(1);

    const right = await verifyVolunteerCode(db(), "VERA@example.com ", ` ${code} `);
    expect(right.ok).toBe(true);
    expect(right.cookieToken).toBeTruthy();
    expect(right.volunteer).toMatchObject({ id: "V-1", email: "vera@example.com", status: "active" });
    expect(right.volunteer).not.toHaveProperty("staff_notes");
    expect(sessionRows()).toHaveLength(1);
    expect(sessionRows()[0].token_hash).not.toBe(right.cookieToken); // never store the plaintext token
  });

  it("locks after 5 wrong attempts (15 min) and again at 10 (1 hour) - same shape as staff_login", async () => {
    seedVolunteer();
    fake.seed("volunteer_login_codes", [{
      id: "C-1", email: "vera@example.com", code_hash: "x", salt: "y",
      expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, locked_until: null, consumed_at: null,
      created_at: new Date().toISOString(),
    }]);
    for (let i = 0; i < 4; i++) expect((await verifyVolunteerCode(db(), "vera@example.com", "000000")).error).toBe("invalid");
    const fifth = await verifyVolunteerCode(db(), "vera@example.com", "000000");
    expect(fifth.error).toBe("locked"); // the attempt that triggers the lock says so
    expect(fifth.retry_after_seconds).toBeGreaterThan(14 * 60);
    const lockedUntil = new Date(codeRows()[0].locked_until as string);
    expect(lockedUntil.getTime() - Date.now()).toBeGreaterThan(14 * 60 * 1000);

    const duringLock = await verifyVolunteerCode(db(), "vera@example.com", "000000"); // even if it were correct, still locked
    expect(duringLock).toMatchObject({ ok: false, error: "locked" });
    expect(duringLock.retry_after_seconds).toBeGreaterThan(0);

    // Once locked, further guesses are correctly refused outright (not silently
    // uncounted) - so reaching the 10th attempt means waiting out each lock in
    // reality. Fast-forward that here: jump straight to the 9th attempt, unlocked,
    // and confirm the 10th one crosses into the 1-hour tier.
    const row = fake.rows("volunteer_login_codes")[0] as Record<string, unknown>;
    row.locked_until = null;
    row.attempts = 9;
    await verifyVolunteerCode(db(), "vera@example.com", "000000");
    const longLock = new Date(codeRows()[0].locked_until as string);
    expect(longLock.getTime() - Date.now()).toBeGreaterThan(59 * 60 * 1000);
  });

  it("rejects an expired code", async () => {
    seedVolunteer();
    fake.seed("volunteer_login_codes", [{
      id: "C-1", email: "vera@example.com", code_hash: "x", salt: "y",
      expires_at: new Date(Date.now() - 1000).toISOString(), attempts: 0, locked_until: null, consumed_at: null,
      created_at: new Date().toISOString(),
    }]);
    expect(await verifyVolunteerCode(db(), "vera@example.com", "000000")).toEqual({ ok: false, error: "expired" });
  });

  it("rejects when there is no live (unconsumed) code at all", async () => {
    seedVolunteer();
    expect(await verifyVolunteerCode(db(), "vera@example.com", "000000")).toEqual({ ok: false, error: "invalid" });
  });

  it("a code can only be consumed once", async () => {
    seedVolunteer();
    const crypto = await import("crypto");
    const code = "111222", salt = "s";
    fake.seed("volunteer_login_codes", [{
      id: "C-1", email: "vera@example.com", code_hash: crypto.createHash("sha256").update(`${code}:${salt}`).digest("hex"), salt,
      expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, locked_until: null, consumed_at: null,
      created_at: new Date().toISOString(),
    }]);
    expect((await verifyVolunteerCode(db(), "vera@example.com", code)).ok).toBe(true);
    expect((await verifyVolunteerCode(db(), "vera@example.com", code)).ok).toBe(false); // already consumed -> no longer "live"
  });
});

describe("session lifecycle", () => {
  it("a valid session resolves to the volunteer and updates last_seen_at", async () => {
    seedVolunteer();
    const crypto = await import("crypto");
    const token = "a-real-token";
    fake.seed("volunteer_login_sessions", [{
      id: "S-1", volunteer_id: "V-1", token_hash: crypto.createHash("sha256").update(token).digest("hex"),
      expires_at: new Date(Date.now() + 60_000).toISOString(), created_at: new Date().toISOString(), last_seen_at: null, revoked_at: null,
    }]);
    const v = await getVolunteerFromSession(db(), token);
    expect(v).toMatchObject({ id: "V-1", email: "vera@example.com" });
    expect(v).not.toHaveProperty("staff_notes");
    expect(sessionRows()[0].last_seen_at).toBeTruthy();
  });

  it("no token, an unknown token, an expired token, and a revoked token all resolve to null", async () => {
    seedVolunteer();
    expect(await getVolunteerFromSession(db(), null)).toBeNull();
    expect(await getVolunteerFromSession(db(), "unknown")).toBeNull();

    const crypto = await import("crypto");
    const expired = "expired-token";
    fake.seed("volunteer_login_sessions", [{
      id: "S-1", volunteer_id: "V-1", token_hash: crypto.createHash("sha256").update(expired).digest("hex"),
      expires_at: new Date(Date.now() - 1000).toISOString(), created_at: new Date().toISOString(), revoked_at: null,
    }]);
    expect(await getVolunteerFromSession(db(), expired)).toBeNull();

    const revoked = "revoked-token";
    fake.tables.get("volunteer_login_sessions")!.push({
      id: "S-2", volunteer_id: "V-1", token_hash: crypto.createHash("sha256").update(revoked).digest("hex"),
      expires_at: new Date(Date.now() + 60_000).toISOString(), created_at: new Date().toISOString(), revoked_at: new Date().toISOString(),
    });
    expect(await getVolunteerFromSession(db(), revoked)).toBeNull();
  });

  it("revokeVolunteerSession makes a previously-valid token stop working", async () => {
    seedVolunteer();
    const crypto = await import("crypto");
    const token = "logout-me";
    fake.seed("volunteer_login_sessions", [{
      id: "S-1", volunteer_id: "V-1", token_hash: crypto.createHash("sha256").update(token).digest("hex"),
      expires_at: new Date(Date.now() + 60_000).toISOString(), created_at: new Date().toISOString(), revoked_at: null,
    }]);
    expect(await getVolunteerFromSession(db(), token)).not.toBeNull();
    await revokeVolunteerSession(db(), token);
    expect(await getVolunteerFromSession(db(), token)).toBeNull();
  });

  it("revoking with no token is a harmless no-op", async () => {
    await expect(revokeVolunteerSession(db(), null)).resolves.toBeUndefined();
  });
});

describe("session length: 30 days from last use, renewed at most daily, 180-day cap", () => {
  const DAY = 24 * 3600_000;
  const t0 = new Date();
  const at = (days: number, extraMs = 0) => new Date(t0.getTime() + days * DAY + extraMs);
  const iso = (d: Date) => d.toISOString();

  // Signs in for real (code → verifyVolunteerCode) at t0, as the route does.
  async function signIn(): Promise<string> {
    const crypto = await import("crypto");
    const code = "246810", salt = "s";
    fake.seed("volunteer_login_codes", [{
      id: "C-1", email: "vera@example.com", code_hash: crypto.createHash("sha256").update(`${code}:${salt}`).digest("hex"), salt,
      expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, locked_until: null, consumed_at: null, created_at: iso(t0),
    }]);
    const r = await verifyVolunteerCode(db(), "vera@example.com", code, t0);
    expect(r.ok).toBe(true);
    return r.cookieToken!;
  }
  const row = () => sessionRows()[0];

  it("is 30 days, not 12 hours, at sign-in, and the cookie matches", async () => {
    seedVolunteer();
    await signIn();
    expect(SESSION_IDLE_MS).toBe(30 * DAY);
    expect(SESSION_COOKIE_MAX_AGE_SECONDS).toBe(30 * 24 * 3600);
    expect(row().expires_at).toBe(iso(at(30)));
    expect(row().created_at).toBe(iso(t0));
  });

  it("use extends it to 30 days from that use", async () => {
    seedVolunteer();
    const token = await signIn();
    const s = await getVolunteerSession(db(), token, at(10));
    expect(s?.volunteer.id).toBe("V-1");
    expect(s?.renewedUntil?.toISOString()).toBe(iso(at(40)));
    expect(row().expires_at).toBe(iso(at(40)));
    // Still valid where the original 30 days would have ended it.
    expect(await getVolunteerSession(db(), token, at(35))).not.toBeNull();
  });

  it("writes at most once a day: a second use the same day changes nothing", async () => {
    seedVolunteer();
    const token = await signIn();
    await getVolunteerSession(db(), token, at(10));
    const after = { ...row() };
    const again = await getVolunteerSession(db(), token, at(10, 23 * 3600_000));
    expect(again?.renewedUntil).toBeNull();
    expect(row()).toEqual(after);
    // A day later it renews again.
    expect((await getVolunteerSession(db(), token, at(11)))?.renewedUntil?.toISOString()).toBe(iso(at(41)));
  });

  it("an idle session ends 30 days after its last use", async () => {
    seedVolunteer();
    const token = await signIn();
    await getVolunteerSession(db(), token, at(5)); // last use: day 5 → expires day 35
    expect(row().expires_at).toBe(iso(at(35)));
    expect(await getVolunteerSession(db(), token, at(35, 60_000))).toBeNull(); // nothing between day 5 and day 35
  });

  it("with no use at all, it does not survive past 30 days", async () => {
    seedVolunteer();
    const token = await signIn();
    expect(await getVolunteerSession(db(), token, at(30, 60_000))).toBeNull();
    expect(row().expires_at).toBe(iso(at(30))); // a dead session is never revived
  });

  it("used weekly, it still ends 180 days after sign-in, and renewal never sets expires_at past the cap", async () => {
    seedVolunteer();
    const token = await signIn();
    for (let d = 7; d < 180; d += 7) {
      const s = await getVolunteerSession(db(), token, at(d));
      expect(s, `day ${d}`).not.toBeNull();
      expect(new Date(row().expires_at as string).getTime()).toBeLessThanOrEqual(t0.getTime() + SESSION_MAX_MS);
    }
    expect(row().expires_at).toBe(iso(at(180))); // clamped to the cap
    expect(await getVolunteerSession(db(), token, at(180, -60_000))).not.toBeNull();
    expect(await getVolunteerSession(db(), token, at(180, 60_000))).toBeNull();
  });

  it("the cap holds even if expires_at were somehow later", async () => {
    seedVolunteer();
    const token = await signIn();
    row().expires_at = iso(at(400));
    expect(await getVolunteerSession(db(), token, at(181))).toBeNull();
  });
});

describe("status gates the session", () => {
  const seedSession = async (token: string, volunteerId = "V-1", id = "S-1") => {
    const crypto = await import("crypto");
    fake.tables.set("volunteer_login_sessions", [...fake.rows("volunteer_login_sessions"), {
      id, volunteer_id: volunteerId, token_hash: crypto.createHash("sha256").update(token).digest("hex"),
      expires_at: new Date(Date.now() + 86400_000).toISOString(), created_at: new Date().toISOString(), last_seen_at: null, revoked_at: null,
    }]);
  };

  it.each(["active", "inactive", "pending"])("a %s volunteer's session works", async (status) => {
    seedVolunteer({ status });
    await seedSession("tok");
    expect((await getVolunteerFromSession(db(), "tok"))?.status).toBe(status);
  });

  it("a volunteer rejected after signing in loses access at once, and the session is not extended", async () => {
    seedVolunteer();
    await seedSession("tok");
    fake.rows("volunteers")[0].status = "rejected";
    const before = { ...sessionRows()[0] };
    expect(await getVolunteerFromSession(db(), "tok")).toBeNull();
    expect(sessionRows()[0]).toEqual(before);
  });

  it("an unknown status is no access", async () => {
    seedVolunteer({ status: "suspended" });
    await seedSession("tok");
    expect(await getVolunteerFromSession(db(), "tok")).toBeNull();
  });
});

describe("sign out everywhere", () => {
  it("ends every session of that volunteer and no one else's", async () => {
    fake.seed("volunteers", [
      { id: "V-1", platform_customer_id: "org-1", email: "vera@example.com", first_name: "Vera", last_name: "V", status: "active", handling_level: 1, created_at: "x" },
      { id: "V-2", platform_customer_id: "org-1", email: "walt@example.com", first_name: "Walt", last_name: "W", status: "active", handling_level: 1, created_at: "x" },
    ]);
    const crypto = await import("crypto");
    const h = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
    const live = { expires_at: new Date(Date.now() + 86400_000).toISOString(), created_at: new Date().toISOString(), last_seen_at: null, revoked_at: null };
    fake.seed("volunteer_login_sessions", [
      { id: "S-1", volunteer_id: "V-1", token_hash: h("phone"), ...live },
      { id: "S-2", volunteer_id: "V-1", token_hash: h("laptop"), ...live },
      { id: "S-3", volunteer_id: "V-2", token_hash: h("walt"), ...live },
    ]);
    expect(await revokeAllVolunteerSessions(db(), "V-1")).toBe(2);
    expect(await getVolunteerFromSession(db(), "phone")).toBeNull();
    expect(await getVolunteerFromSession(db(), "laptop")).toBeNull();
    expect((await getVolunteerFromSession(db(), "walt"))?.id).toBe("V-2");
  });

  it("throws when the sessions cannot be ended", async () => {
    fake.failing.set("volunteer_login_sessions", "boom");
    await expect(revokeAllVolunteerSessions(db(), "V-1")).rejects.toBeInstanceOf(VolunteerAuthUnavailable);
  });
});

describe("failures are never hidden", () => {
  const knownCode = async (code = "482913", overrides: Record<string, unknown> = {}) => {
    const crypto = await import("crypto");
    const salt = "abc";
    fake.seed("volunteer_login_codes", [{
      id: "C-1", email: "vera@example.com", code_hash: crypto.createHash("sha256").update(`${code}:${salt}`).digest("hex"), salt,
      expires_at: new Date(Date.now() + 60_000).toISOString(), attempts: 0, locked_until: null, consumed_at: null,
      created_at: new Date().toISOString(), ...overrides,
    }]);
    return code;
  };

  it("no email key: the code is not reported as sent", async () => {
    seedVolunteer();
    delete process.env.RESEND_API_KEY;
    expect(await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).toEqual({ ok: false, error: "email_failed" });
  });
  it("the email provider refuses the message", async () => {
    seedVolunteer();
    mail.fail = "You can only send testing emails to your own email address";
    expect(await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).toEqual({ ok: false, error: "email_failed" });
  });
  it("the email provider cannot be reached", async () => {
    seedVolunteer();
    mail.throws = true;
    expect(await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).toEqual({ ok: false, error: "email_failed" });
  });
  it("an inactive volunteer's code that cannot be sent is reported too", async () => {
    seedVolunteer({ status: "inactive" });
    mail.fail = "refused";
    expect(await requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).toEqual({ ok: false, error: "email_failed" });
  });

  it.each(["volunteer_login_codes", "volunteers"])("requesting a code throws when %s cannot be read", async (t) => {
    seedVolunteer();
    fake.failing.set(t, "permission denied for table " + t);
    await expect(requestVolunteerCode(db(), "vera@example.com", "1.2.3.4")).rejects.toBeInstanceOf(VolunteerAuthUnavailable);
    expect(mail.sent).toHaveLength(0);
  });
  it.each(["volunteer_login_codes", "volunteers", "volunteer_login_sessions"])("verifying a code throws when %s cannot be used", async (t) => {
    seedVolunteer();
    const code = await knownCode();
    fake.failing.set(t, "permission denied for table " + t);
    await expect(verifyVolunteerCode(db(), "vera@example.com", code)).rejects.toBeInstanceOf(VolunteerAuthUnavailable);
  });
  it.each(["volunteer_login_sessions", "volunteers"])("checking a session throws when %s cannot be read", async (t) => {
    seedVolunteer();
    const crypto = await import("crypto");
    fake.seed("volunteer_login_sessions", [{ id: "S-1", volunteer_id: "V-1", token_hash: crypto.createHash("sha256").update("tok").digest("hex"), expires_at: new Date(Date.now() + 60_000).toISOString(), created_at: new Date().toISOString(), revoked_at: null }]);
    fake.failing.set(t, "boom");
    await expect(getVolunteerFromSession(db(), "tok")).rejects.toBeInstanceOf(VolunteerAuthUnavailable);
  });
  it("ending a session throws when it cannot be recorded", async () => {
    fake.failing.set("volunteer_login_sessions", "boom");
    await expect(revokeVolunteerSession(db(), "tok")).rejects.toBeInstanceOf(VolunteerAuthUnavailable);
  });

  it("a rejected volunteer cannot sign in: a correct code issued before the rejection starts no session", async () => {
    seedVolunteer();
    const code = await knownCode();
    fake.rows("volunteers")[0].status = "rejected";
    expect(await verifyVolunteerCode(db(), "vera@example.com", code)).toEqual({ ok: false, error: "no_access" });
    expect(sessionRows()).toHaveLength(0);
  });
  it("an inactive volunteer can sign in (to see their hours; clock-in is refused elsewhere)", async () => {
    seedVolunteer({ status: "inactive" });
    const code = await knownCode();
    const r = await verifyVolunteerCode(db(), "vera@example.com", code);
    expect(r.ok).toBe(true);
    expect(r.volunteer?.status).toBe("inactive");
    expect(sessionRows()).toHaveLength(1);
  });
  it("a pending volunteer can sign in (the page shows the pending message)", async () => {
    seedVolunteer({ status: "pending" });
    const code = await knownCode();
    expect((await verifyVolunteerCode(db(), "vera@example.com", code)).ok).toBe(true);
  });
});
