import { NextRequest, NextResponse } from "next/server";
import { signedInVolunteer, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { clockIn } from "@/lib/volunteerShifts";
import { parseClockInLocation } from "@/lib/volunteerHours";
import { SESSION_COOKIE } from "@/lib/volunteerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Starts a shift (source 'app') at the server's time. Location never blocks:
// outside the geofence, denied or unavailable are recorded and flagged for
// staff. If a shift is already open, that shift is returned instead.
export async function POST(req: NextRequest) {
  return volunteerRoute("clock-in", async () => {
    if (!req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.json({ ok: false }, { status: 401 });
    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 }); }
    const loc = parseClockInLocation(body);
    if (!loc) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });

    const db = volunteerDb();
    const v = await signedInVolunteer(req, db);
    if (!v) return NextResponse.json({ ok: false }, { status: 401 });
    const r = await clockIn(db, v, loc, new Date());
    if (!r.ok) return NextResponse.json(r, { status: 403 });
    return NextResponse.json(r, { status: r.already_open ? 200 : 201 });
  });
}
