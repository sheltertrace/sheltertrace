import { NextRequest, NextResponse } from "next/server";
import { signedInVolunteer, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { clockOut, isShiftId } from "@/lib/volunteerShifts";
import { SESSION_COOKIE } from "@/lib/volunteerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Ends the signed-in volunteer's own open shift. Safe to retry: a shift that
// is already closed comes back as already_closed (or auto_closed), not an error.
// Another volunteer's shift id is indistinguishable from a missing one (404).
export async function POST(req: NextRequest) {
  return volunteerRoute("clock-out", async () => {
    if (!req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.json({ ok: false }, { status: 401 });
    let body: { shift_id?: unknown };
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 }); }
    if (!isShiftId(body?.shift_id)) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });

    const db = volunteerDb();
    const v = await signedInVolunteer(req, db);
    if (!v) return NextResponse.json({ ok: false }, { status: 401 });
    const r = await clockOut(db, v, body.shift_id, new Date());
    return NextResponse.json(r, { status: r.ok ? 200 : 404 });
  });
}
