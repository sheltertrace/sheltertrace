import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { listShifts, parseShiftFilters } from "@/lib/volunteerShifts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Staff hours list: every shift of the staff account's customer in a date
// range, optionally one volunteer's, with flags (worth a look, not blocked).
// ?volunteer_id=&from=YYYY-MM-DD&to=YYYY-MM-DD (shelter dates, inclusive; default the last 30 days).
// Signed staff session + exact role required.
export async function GET(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "manage volunteer hours");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff shifts", async () => {
    const now = new Date();
    const filters = parseShiftFilters(req.nextUrl.searchParams, now);
    if (!filters) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    return NextResponse.json({ ok: true, ...(await listShifts(volunteerDb(), customerId, filters, now)) });
  });
}
