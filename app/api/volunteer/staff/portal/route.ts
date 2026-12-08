import { NextRequest, NextResponse } from "next/server";
import { authorizeStaff } from "@/lib/staffApiAuth";
import { VOLUNTEER_MANAGER_ROLES } from "@/lib/volunteerRoster";
import { staffCustomerId, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";
import { applyPortalAction, parsePortalRequest, portalAccount } from "@/lib/volunteerPortalAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A volunteer's portal account, from their record (/volunteers/[id]).
// Signed staff session + exact role (Administrator, Auxiliary Officer /
// Volunteer Coordinator), checked on every request.
//
// GET ?person_id=…  → { ok, account } or { ok, account: null, reason }
// POST { person_id, action: sign_out_everywhere | deactivate | reactivate }
//   200 { ok, account, ended? } · 404 { reason: no_person | no_email | no_account }
//   409 { reason: rejected } · 400 malformed · 401/403 staff auth · 503 unavailable

export async function GET(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "manage volunteer portal access");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff portal", async () => {
    const personId = req.nextUrl.searchParams.get("person_id") || "";
    if (!personId || personId.length > 100) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    const a = await portalAccount(volunteerDb(), customerId, personId, new Date());
    return NextResponse.json(typeof a === "string" ? { ok: true, account: null, reason: a } : { ok: true, account: a });
  });
}

export async function POST(req: NextRequest) {
  const auth = await authorizeStaff(req, VOLUNTEER_MANAGER_ROLES, "manage volunteer portal access");
  if (!auth.ok) return auth.response;
  return volunteerRoute("staff portal action", async () => {
    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 }); }
    const parsed = parsePortalRequest(body);
    if (!parsed) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
    const customerId = staffCustomerId(auth.account);
    if (!customerId) return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    const r = await applyPortalAction(volunteerDb(), customerId, parsed.person_id, parsed.action, new Date());
    if (!r.ok) return NextResponse.json({ ok: false, reason: r.reason }, { status: r.reason === "rejected" ? 409 : 404 });
    return NextResponse.json(r);
  });
}
