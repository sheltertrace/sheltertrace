// SERVER ONLY. The Supabase client and error handling shared by the
// /api/volunteer/* routes. The volunteer tables are locked to the service role;
// there is deliberately no fallback to the public key, which would only turn
// every request into a silent permission failure.
import { NextResponse, type NextRequest } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getVolunteerSession, SESSION_COOKIE, VolunteerAuthUnavailable, type VolunteerSession } from "./volunteerAuth";
import { SHELTER_PLATFORM_CUSTOMER_ID } from "./tenancy";
import type { VerifiedStaff } from "./courtPacket/serverAuth";

/**
 * The session the cookie belongs to, or null (no cookie, expired, revoked,
 * past the cap, or a volunteer without portal access). session.volunteer.id is
 * the id used everywhere downstream. Pass the response through
 * withRenewedCookie so a renewed session's cookie is extended too.
 */
export async function signedInVolunteer(req: NextRequest, db: SupabaseClient): Promise<(VolunteerSession & { token: string }) | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const s = await getVolunteerSession(db, token);
  return s ? { ...s, token } : null;
}

const COOKIE_BASE = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };

/** Sets the session cookie to expire with the session row. */
export function setSessionCookie(res: NextResponse, token: string, until: Date, now: Date = new Date()): NextResponse {
  res.cookies.set(SESSION_COOKIE, token, { ...COOKIE_BASE, maxAge: Math.max(0, Math.floor((until.getTime() - now.getTime()) / 1000)) });
  return res;
}

export function clearSessionCookie(res: NextResponse): NextResponse {
  res.cookies.set(SESSION_COOKIE, "", { ...COOKIE_BASE, maxAge: 0 });
  return res;
}

/** Re-sends the cookie when this request extended the session; otherwise leaves the response alone. */
export function withRenewedCookie(res: NextResponse, s: { token: string; renewedUntil: Date | null }): NextResponse {
  return s.renewedUntil ? setSessionCookie(res, s.token, s.renewedUntil) : res;
}

/** The customer whose volunteers a staff account reviews: its own, or the shelter's for accounts that predate the column. */
export function staffCustomerId(account: VerifiedStaff): string | null {
  return account.platform_customer_id || SHELTER_PLATFORM_CUSTOMER_ID;
}

export function volunteerDb(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new VolunteerAuthUnavailable("SUPABASE_SERVICE_ROLE_KEY is not configured");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Runs a route body; any failure becomes a logged 503 the page can show, never a blank or a false success. */
export async function volunteerRoute(name: string, body: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await body();
  } catch (e) {
    console.error(`[volunteer ${name}]`, e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }
}
