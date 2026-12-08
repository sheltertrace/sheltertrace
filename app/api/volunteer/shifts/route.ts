import { NextRequest, NextResponse } from "next/server";
import { signedInVolunteer, volunteerDb, volunteerRoute, withRenewedCookie } from "@/lib/volunteerServer";
import { myHours } from "@/lib/volunteerShifts";
import { SESSION_COOKIE } from "@/lib/volunteerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed-in volunteer's own hours: open shift, totals, recent shifts.
// Reading closes any shift left open past the auto-close limit. Open to every
// signed-in status: an inactive volunteer keeps proof of their service.
export async function GET(req: NextRequest) {
  return volunteerRoute("shifts", async () => {
    if (!req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.json({ ok: false }, { status: 401 });
    const db = volunteerDb();
    const s = await signedInVolunteer(req, db);
    if (!s) return NextResponse.json({ ok: false }, { status: 401 });
    return withRenewedCookie(NextResponse.json({ ok: true, ...(await myHours(db, s.volunteer, new Date())) }), s);
  });
}
