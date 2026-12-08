import { NextRequest, NextResponse } from "next/server";
import { revokeAllVolunteerSessions, SESSION_COOKIE } from "@/lib/volunteerAuth";
import { clearSessionCookie, signedInVolunteer, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Sign out everywhere (a lost phone): ends every session of the signed-in
// volunteer, this one included, and clears this device's cookie.
// 200 { ok, ended } · 401 not signed in · 503 the sessions could not be ended
// (then the cookie is kept: the volunteer is told it did not work and can retry).
export async function POST(req: NextRequest) {
  return volunteerRoute("logout-all", async () => {
    if (!req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.json({ ok: false }, { status: 401 });
    const db = volunteerDb();
    const s = await signedInVolunteer(req, db);
    if (!s) return clearSessionCookie(NextResponse.json({ ok: false }, { status: 401 }));
    const ended = await revokeAllVolunteerSessions(db, s.volunteer.id);
    return clearSessionCookie(NextResponse.json({ ok: true, ended }));
  });
}
