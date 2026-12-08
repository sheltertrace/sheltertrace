import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { isShiftId, shiftHistory } from "@/lib/volunteerShifts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The audit trail of one shift: who changed what, when. ?id=<shift id>
export async function GET(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "view volunteer hours history");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff shift history", async () => {
    const id = req.nextUrl.searchParams.get("id");
    if (!isShiftId(id)) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    return NextResponse.json({ ok: true, history: await shiftHistory(volunteerDb(), customerId, id) });
  });
}
