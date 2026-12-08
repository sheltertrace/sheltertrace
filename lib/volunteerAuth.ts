// SERVER ONLY. Volunteer login (email + 6-digit code) — a genuinely separate
// identity from staff_accounts, verified entirely server-side. The browser
// never gets a Supabase client for any of this: these functions are called
// only from the /api/volunteer/* route handlers, using the service-role key,
// against the locked volunteer_login_codes / volunteer_login_sessions /
// volunteers tables (RLS on, no policies — see the foundation migration).
//
// Session model: an opaque random token lives ONLY in the httpOnly cookie;
// the database stores just its SHA-256 hash. Verifying a session means
// hashing the presented token and looking up that hash — the token itself is
// never persisted anywhere, so a database read alone can't produce a working
// session (the same shape used for staff_verify_session, but as a stored,
// revocable session rather than a stateless signed one, since nothing here
// needs a browser-verifiable signature — every check already goes through
// the server).
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomBytes, randomInt, createHash } from "crypto";
import { Resend } from "resend";
import { AGENCY_NAME } from "./shelterInfo";
import { emailFrom, logEmailSent } from "./email";

export const SESSION_COOKIE = "v_session";
const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DAY_MS = 24 * 60 * 60 * 1000;
// Volunteers open the portal about once a week, at the start of a shift, often
// on a poor signal: a session lasts while it is used. 30 days without use ends
// it; each use pushes expires_at (and the cookie) out to 30 days again, written
// at most once a day. Whatever the use, 180 days after sign-in a new code is
// needed. The cookie never outlives the session row, which stays the authority.
export const SESSION_IDLE_MS = 30 * DAY_MS;
export const SESSION_MAX_MS = 180 * DAY_MS;
export const SESSION_RENEW_EVERY_MS = DAY_MS;
export const SESSION_COOKIE_MAX_AGE_SECONDS = SESSION_IDLE_MS / 1000;
const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_REQUESTS_PER_EMAIL = 8;
const MAX_REQUESTS_PER_IP = 20;
// Same shape as staff_login: 5 wrong -> 15 min, 10 wrong -> 1 hour.
const LOCK_AFTER_5_MS = 15 * 60 * 1000;
const LOCK_AFTER_10_MS = 60 * 60 * 1000;

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
function hashCode(code: string, salt: string): string {
  return sha256(`${code}:${salt}`);
}
function randomSixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}
export function randomSessionToken(): string {
  return randomBytes(32).toString("base64url");
}
/** Timing filler for the "no such row" branches, so they cost about the same as the real path. */
function equalizeTiming(): void {
  hashCode(randomSixDigitCode(), randomBytes(16).toString("hex"));
}

export interface VolunteerSafe {
  id: string;
  platform_customer_id: string;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  status: "pending" | "active" | "inactive" | "rejected";
  handling_level: number;
  volunteer_since: string | null;
  created_at: string;
}

// What each account status may do in the portal:
//   active    full access
//   inactive  sign in and view their own hours; no clock-in (proof of service after leaving)
//   pending   sign in; no clock-in
//   rejected  nothing: no code, no session, existing sessions stop working
/** May sign in and hold a session. */
export function isPortalStatus(status: unknown): boolean {
  return status === "active" || status === "inactive" || status === "pending";
}
/** May start a shift. */
export function canClockIn(status: unknown): boolean {
  return status === "active";
}

// staff_notes is internal-only by the table's own design — never let it reach the client.
function toSafeVolunteer(row: Record<string, unknown>): VolunteerSafe {
  return {
    id: row.id as string,
    platform_customer_id: row.platform_customer_id as string,
    email: row.email as string,
    first_name: row.first_name as string,
    last_name: row.last_name as string,
    phone: (row.phone as string) ?? null,
    status: row.status as VolunteerSafe["status"],
    handling_level: row.handling_level as number,
    volunteer_since: (row.volunteer_since as string) ?? null,
    created_at: row.created_at as string,
  };
}

/**
 * The database or email provider could not be reached or refused the request.
 * Never swallowed: the route turns it into a visible "try again" error.
 */
export class VolunteerAuthUnavailable extends Error {}

type DbResult<T> = { data: T; error: { message: string } | null; count?: number | null };
export function checked<T>(res: DbResult<T>, what: string): DbResult<T> {
  if (res.error) throw new VolunteerAuthUnavailable(`${what}: ${res.error.message}`);
  return res;
}

// ilike treats % and _ as wildcards; a typed address must match itself only.
export function exactIlike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

async function findVolunteerByEmail(db: SupabaseClient, email: string): Promise<Record<string, unknown> | null> {
  // Matches by email alone — fine while there is exactly one shelter customer;
  // revisit (scope by platform_customer_id too) before a second one ever has volunteers.
  const { data } = checked(await db.from("volunteers").select("*").ilike("email", exactIlike(email)).limit(1).maybeSingle(), "volunteer lookup");
  return (data as Record<string, unknown>) ?? null;
}

/** True only when the provider accepted the message. */
async function sendVolunteerEmail(kind: string, email: string, subject: string, html: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) { console.error("[volunteerAuth] RESEND_API_KEY not configured — email not sent"); return false; }
  try {
    const resend = new Resend(apiKey);
    const { data, error } = await resend.emails.send({ from: emailFrom(`${AGENCY_NAME} Volunteers`), to: [email], subject, html });
    if (error) { console.error("[volunteerAuth] Resend error:", error.message); return false; }
    logEmailSent("volunteerAuth", kind, data?.id);
    return true;
  } catch (e) {
    console.error("[volunteerAuth] send failed:", e);
    return false;
  }
}

const emailBody = (inner: string) => `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f172a;line-height:1.6">${inner}</div>`;

const codeEmail = (code: string) => emailBody(`
  <p>Your ${AGENCY_NAME} volunteer sign-in code is:</p>
  <p style="font-size:32px;font-weight:800;letter-spacing:4px;margin:16px 0">${code}</p>
  <p style="color:#64748b;font-size:13px">This code expires in 10 minutes. If you didn't request this, you can ignore this email.</p>`);

export interface RequestCodeResult { ok: boolean; error?: "rate_limited" | "email_failed"; retry_after_seconds?: number }

/**
 * The response never says whether `email` belongs to a volunteer. An active,
 * pending or inactive volunteer gets a code (an inactive one may sign in to see
 * their hours, e.g. for a school or court letter); a rejected volunteer and any
 * other address get nothing. Every request counts toward the rate limits.
 *
 * Errors are not hidden: a database failure throws VolunteerAuthUnavailable,
 * and an email the provider refused returns email_failed.
 */
export async function requestVolunteerCode(db: SupabaseClient, emailRaw: string, ip: string): Promise<RequestCodeResult> {
  const email = emailRaw.trim().toLowerCase();
  const windowStart = new Date(Date.now() - RATE_WINDOW_MS).toISOString();

  const [byEmail, byIp] = await Promise.all([
    db.from("volunteer_login_codes").select("id", { count: "exact", head: true }).eq("email", email).gte("created_at", windowStart),
    db.from("volunteer_login_codes").select("id", { count: "exact", head: true }).eq("request_ip", ip).gte("created_at", windowStart),
  ]);
  const emailCount = checked(byEmail as DbResult<unknown>, "rate limit (email)").count;
  const ipCount = checked(byIp as DbResult<unknown>, "rate limit (ip)").count;
  if ((emailCount ?? 0) >= MAX_REQUESTS_PER_EMAIL || (ipCount ?? 0) >= MAX_REQUESTS_PER_IP) {
    return { ok: false, error: "rate_limited", retry_after_seconds: RATE_WINDOW_MS / 1000 };
  }

  const volunteer = await findVolunteerByEmail(db, email);
  if (!volunteer || volunteer.status === "rejected") {
    equalizeTiming();
    return { ok: true };
  }

  // A currently-locked code for this email blocks issuing a new one — otherwise
  // asking for a fresh code would trivially reset a lockout's guess counter.
  const { data: liveRows } = checked(await db.from("volunteer_login_codes")
    .select("locked_until").eq("email", email).is("consumed_at", null).gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false }).limit(1), "live code lookup");
  const live = (liveRows as { locked_until: string | null }[] | null)?.[0];
  if (live?.locked_until && new Date(live.locked_until) > new Date()) {
    return { ok: true };
  }

  // A fresh code supersedes any other still-live one for this email.
  checked(await db.from("volunteer_login_codes")
    .update({ consumed_at: new Date().toISOString() })
    .eq("email", email).is("consumed_at", null).gt("expires_at", new Date().toISOString()), "supersede old code");

  const code = randomSixDigitCode();
  const salt = randomBytes(16).toString("hex");
  checked(await db.from("volunteer_login_codes").insert({
    email, code_hash: hashCode(code, salt), salt,
    expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
    request_ip: ip,
  }), "store code");

  return (await sendVolunteerEmail("sign-in code", email, `Your sign-in code: ${code}`, codeEmail(code))) ? { ok: true } : { ok: false, error: "email_failed" };
}

export interface VerifyCodeResult {
  ok: boolean;
  error?: "invalid" | "locked" | "expired" | "no_access";
  retry_after_seconds?: number;
  cookieToken?: string;
  sessionExpiresAt?: Date;
  volunteer?: VolunteerSafe;
}

export async function verifyVolunteerCode(db: SupabaseClient, emailRaw: string, codeRaw: string, now: Date = new Date()): Promise<VerifyCodeResult> {
  const email = emailRaw.trim().toLowerCase();
  const code = codeRaw.trim();

  const { data: rows } = checked(await db.from("volunteer_login_codes").select("*")
    .eq("email", email).is("consumed_at", null)
    .order("created_at", { ascending: false }).limit(1), "code lookup");
  const row = (rows as Record<string, unknown>[] | null)?.[0];
  if (!row) { equalizeTiming(); return { ok: false, error: "invalid" }; }

  if (row.locked_until && new Date(row.locked_until as string) > new Date()) {
    return { ok: false, error: "locked", retry_after_seconds: Math.ceil((new Date(row.locked_until as string).getTime() - Date.now()) / 1000) };
  }
  if (new Date(row.expires_at as string) < new Date()) return { ok: false, error: "expired" };

  if (hashCode(code, row.salt as string) !== row.code_hash) {
    const attempts = (row.attempts as number) + 1;
    const locked_until = attempts >= 10 ? new Date(Date.now() + LOCK_AFTER_10_MS).toISOString()
      : attempts >= 5 ? new Date(Date.now() + LOCK_AFTER_5_MS).toISOString()
      : null;
    checked(await db.from("volunteer_login_codes").update({ attempts, locked_until }).eq("id", row.id as string), "record attempt");
    return locked_until
      ? { ok: false, error: "locked", retry_after_seconds: Math.ceil((new Date(locked_until).getTime() - Date.now()) / 1000) }
      : { ok: false, error: "invalid" };
  }

  checked(await db.from("volunteer_login_codes").update({ consumed_at: new Date().toISOString() }).eq("id", row.id as string), "consume code");

  const volunteer = await findVolunteerByEmail(db, email);
  if (!volunteer) return { ok: false, error: "invalid" }; // defensive: a code is only ever issued for a real volunteer
  // The code proved the caller owns this address, so the account state can be told to them.
  // Rejected: no access at all. Inactive and pending sign in; what they can do is gated per route.
  if (!isPortalStatus(volunteer.status)) return { ok: false, error: "no_access" };

  const token = randomSessionToken();
  const sessionExpiresAt = new Date(now.getTime() + SESSION_IDLE_MS);
  checked(await db.from("volunteer_login_sessions").insert({
    volunteer_id: volunteer.id as string,
    token_hash: sha256(token),
    created_at: now.toISOString(),
    last_seen_at: now.toISOString(),
    expires_at: sessionExpiresAt.toISOString(),
  }), "start session");

  return { ok: true, cookieToken: token, sessionExpiresAt, volunteer: toSafeVolunteer(volunteer) };
}

export interface VolunteerSession {
  volunteer: VolunteerSafe;
  /** Set when this request extended the session: the route re-sends the cookie to last until then. */
  renewedUntil: Date | null;
}

/**
 * The volunteer a session token belongs to, or null: no token, unknown,
 * revoked, idle past expires_at, past the 180-day cap, or a volunteer with no
 * portal access (rejected, or deleted). A rejected volunteer's sessions stop
 * working at once, without waiting for them to expire.
 *
 * Use extends the session to 30 days from now (never past the cap), written at
 * most once a day: last_seen_at records when it was last extended.
 */
export async function getVolunteerSession(db: SupabaseClient, token: string | undefined | null, now: Date = new Date()): Promise<VolunteerSession | null> {
  if (!token) return null;
  const { data: rows } = checked(await db.from("volunteer_login_sessions").select("*")
    .eq("token_hash", sha256(token)).is("revoked_at", null)
    .gt("expires_at", now.toISOString())
    .gt("created_at", new Date(now.getTime() - SESSION_MAX_MS).toISOString())
    .limit(1), "session lookup");
  const session = (rows as { id: string; volunteer_id: string; created_at: string; last_seen_at: string | null; expires_at: string }[] | null)?.[0];
  if (!session) return null;

  const { data: volunteer } = checked(await db.from("volunteers").select("*").eq("id", session.volunteer_id).maybeSingle(), "session volunteer");
  if (!volunteer) return null;
  const safe = toSafeVolunteer(volunteer as Record<string, unknown>);
  if (!isPortalStatus(safe.status)) return null; // checked before renewing: a rejected volunteer's session is never extended

  let renewedUntil: Date | null = null;
  const lastRenewed = session.last_seen_at ? new Date(session.last_seen_at).getTime() : 0;
  if (now.getTime() - lastRenewed >= SESSION_RENEW_EVERY_MS) {
    const cap = new Date(session.created_at).getTime() + SESSION_MAX_MS;
    renewedUntil = new Date(Math.min(now.getTime() + SESSION_IDLE_MS, cap));
    checked(await db.from("volunteer_login_sessions")
      .update({ last_seen_at: now.toISOString(), expires_at: renewedUntil.toISOString() })
      .eq("id", session.id), "renew session");
  }
  return { volunteer: safe, renewedUntil };
}

/** As getVolunteerSession, for callers that only need the volunteer. */
export async function getVolunteerFromSession(db: SupabaseClient, token: string | undefined | null, now: Date = new Date()): Promise<VolunteerSafe | null> {
  return (await getVolunteerSession(db, token, now))?.volunteer ?? null;
}

export async function revokeVolunteerSession(db: SupabaseClient, token: string | undefined | null): Promise<void> {
  if (!token) return;
  checked(await db.from("volunteer_login_sessions").update({ revoked_at: new Date().toISOString() }).eq("token_hash", sha256(token)), "end session");
}

/** Sign out everywhere: ends every live session of this volunteer. Returns how many were ended. */
export async function revokeAllVolunteerSessions(db: SupabaseClient, volunteerId: string, now: Date = new Date()): Promise<number> {
  const { data } = checked(await db.from("volunteer_login_sessions")
    .update({ revoked_at: now.toISOString() })
    .eq("volunteer_id", volunteerId).is("revoked_at", null).gt("expires_at", now.toISOString())
    .select("id"), "end all sessions");
  return Array.isArray(data) ? data.length : 0;
}

/** Live (signed-in) sessions of a volunteer, for the staff record. */
export async function liveVolunteerSessions(db: SupabaseClient, volunteerId: string, now: Date = new Date()): Promise<{ count: number; last_used_at: string | null }> {
  const { data } = checked(await db.from("volunteer_login_sessions").select("last_seen_at")
    .eq("volunteer_id", volunteerId).is("revoked_at", null)
    .gt("expires_at", now.toISOString())
    .gt("created_at", new Date(now.getTime() - SESSION_MAX_MS).toISOString()), "count sessions");
  const rows = (data as { last_seen_at: string | null }[] | null) || [];
  const last = rows.map((r) => r.last_seen_at).filter((x): x is string => !!x).sort().pop() ?? null;
  return { count: rows.length, last_used_at: last };
}
