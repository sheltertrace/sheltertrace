import { NextResponse } from "next/server";
import { staffSessionAccount, verifyStaffSession } from "./courtPacket/serverAuth";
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
  const account = await staffSessionAccount(req.headers.get("x-staff-token"));
  if (!account) return NextResponse.json({ success: false, error: "Not authorized. Sign in again." }, { status: 401 });
  if (!hasRole(account, ...roles)) {
    return NextResponse.json({ success: false, error: `Your role can't send this email. Allowed: ${roles.join(", ")}.` }, { status: 403 });
  }
  return null;
}
