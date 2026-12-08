import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { parseEditRequest, staffEditShift } from "@/lib/volunteerShifts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Edit a shift's clock-in / clock-out and/or note. Recorded in the audit trail
// by the database, naming the signed-in staff account (from the session, never
// the body). 200 { ok, item } · 400 malformed · 404 not found · 422 invalid times.
export async function POST(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "edit volunteer hours");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff edit shift", async () => {
    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 }); }
    const parsed = parseEditRequest(body);
    if (!parsed) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    const r = await staffEditShift(volunteerDb(), customerId, auth.account.id as string, parsed, new Date());
    if (!r.ok) return NextResponse.json(r, { status: r.error === "not_found" ? 404 : 422 });
    return NextResponse.json(r);
  });
}
