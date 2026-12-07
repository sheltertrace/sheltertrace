import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { verificationQueue } from "@/lib/volunteerShifts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff verification queue: closed, unreviewed volunteer shifts for the
// staff account's customer. Signed staff session + exact role required.
export async function GET(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "review volunteer hours");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff shifts", async () => {
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    return NextResponse.json({ ok: true, ...(await verificationQueue(volunteerDb(), customerId, new Date())) });
  });
}
