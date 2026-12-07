import { NextRequest, NextResponse } from "next/server";
import { signedInVolunteer, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { myHours } from "@/lib/volunteerShifts";
import { SESSION_COOKIE } from "@/lib/volunteerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed-in volunteer's own hours: open shift, totals, recent shifts.
// Reading closes any shift left open past the auto-close limit.
export async function GET(req: NextRequest) {
  return volunteerRoute("shifts", async () => {
    if (!req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.json({ ok: false }, { status: 401 });
    const db = volunteerDb();
    const v = await signedInVolunteer(req, db);
    if (!v) return NextResponse.json({ ok: false }, { status: 401 });
    return NextResponse.json({ ok: true, ...(await myHours(db, v, new Date())) });
  });
}
