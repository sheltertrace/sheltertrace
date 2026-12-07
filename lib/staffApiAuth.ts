import { NextResponse } from "next/server";
import { staffSessionAccount, verifyStaffSession, type VerifiedStaff } from "./courtPacket/serverAuth";
import { hasRole, type StaffRole } from "./roles";

// Shared gate for server routes that must be staff-only (file signing, upload,
// delete). Requires the signed session token from staff_login/staff_verify_session
// (see the 2026-09-28 session-signing fix) — never a client-supplied id, never a
// role/permission claimed by the request body.
export async function requireStaffSession(req: Request): Promise<NextResponse | null> {
  const token = req.headers.get("x-staff-token");
  if (!(await verifyStaffSession(token))) {
    return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  }
  return null; // null = authorized, caller proceeds
}

// As above, and the account's CURRENT role (read from staff_accounts by
// staff_verify_session, not from the request) must be exactly one of `roles`.
// 401 = no valid session; 403 = valid session, role not allowed.
export async function requireStaffRole(req: Request, roles: readonly StaffRole[]): Promise<NextResponse | null> {
  const r = await authorizeStaff(req, roles, "send this email");
  return r.ok ? null : r.response;
}

/** Same check as requireStaffRole, returning the verified account (from the database) for routes that stamp who acted. */
export async function authorizeStaff(
  req: Request, roles: readonly StaffRole[], action: string,
): Promise<{ ok: true; account: VerifiedStaff } | { ok: false; response: NextResponse }> {
  const account = await staffSessionAccount(req.headers.get("x-staff-token"));
  if (!account || !account.id) {
    return { ok: false, response: NextResponse.json({ success: false, error: "Not authorized. Sign in again." }, { status: 401 }) };
  }
  if (!hasRole(account, ...roles)) {
    return { ok: false, response: NextResponse.json({ success: false, error: `Your role can't ${action}. Allowed: ${roles.join(", ")}.` }, { status: 403 }) };
  }
  return { ok: true, account };
}
