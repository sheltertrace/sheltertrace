import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { parseReviewRequest, reviewShifts } from "@/lib/volunteerShifts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Verify or reject one or many shifts. verified_by / rejected_by is the
// signed-in staff account from the session, never a value in the body.
export async function POST(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "review volunteer hours");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff review", async () => {
    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 }); }
    const parsed = parseReviewRequest(body);
    if (!parsed) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    const r = await reviewShifts(volunteerDb(), customerId, auth.account.id as string, parsed.ids, parsed.action, parsed.note, new Date());
    return NextResponse.json({ ok: true, action: parsed.action, ...r });
  });
}
