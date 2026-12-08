import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { parseDeleteRequest, staffDeleteShift } from "@/lib/volunteerShifts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Delete a shift that shouldn't exist. The database keeps the whole row in the
// audit trail (recoverable), naming the signed-in staff account and the reason.
// 200 { ok } · 400 malformed · 404 not found · 409 in use (an animal activity refers to it).
export async function POST(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "delete volunteer hours");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff delete shift", async () => {
    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 }); }
    const parsed = parseDeleteRequest(body);
    if (!parsed) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    const r = await staffDeleteShift(volunteerDb(), customerId, auth.account.id as string, parsed.id, parsed.reason);
    if (!r.ok) return NextResponse.json(r, { status: r.error === "not_found" ? 404 : 409 });
    return NextResponse.json(r);
  });
}
