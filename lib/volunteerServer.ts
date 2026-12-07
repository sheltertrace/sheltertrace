// SERVER ONLY. The Supabase client and error handling shared by the
// /api/volunteer/* routes. The volunteer tables are locked to the service role;
// there is deliberately no fallback to the public key, which would only turn
// every request into a silent permission failure.
import { NextResponse, type NextRequest } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getVolunteerFromSession, SESSION_COOKIE, VolunteerAuthUnavailable, type VolunteerSafe } from "./volunteerAuth";
import { SHELTER_PLATFORM_CUSTOMER_ID } from "./tenancy";
import type { VerifiedStaff } from "./courtPacket/serverAuth";

/** The volunteer the session cookie belongs to, or null (no cookie, expired, revoked). The id used everywhere downstream comes from here. */
export async function signedInVolunteer(req: NextRequest, db: SupabaseClient): Promise<VolunteerSafe | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return getVolunteerFromSession(db, token);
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
