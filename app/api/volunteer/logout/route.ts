import { NextRequest, NextResponse } from "next/server";
import { revokeVolunteerSession, SESSION_COOKIE } from "@/lib/volunteerAuth";
import { volunteerDb } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The cookie is always cleared. If the server-side session could not be ended,
// the response says so (503) so the page can tell the volunteer.
export async function POST(req: NextRequest) {
  let revoked = true;
  try {
    await revokeVolunteerSession(volunteerDb(), req.cookies.get(SESSION_COOKIE)?.value);
  } catch (e) {
    revoked = false;
    console.error("[volunteer logout]", e instanceof Error ? e.message : e);
  }
  const res = NextResponse.json(revoked ? { ok: true } : { ok: false, error: "unavailable" }, { status: revoked ? 200 : 503 });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}
