import { NextRequest, NextResponse } from "next/server";
import { verifyVolunteerCode } from "@/lib/volunteerAuth";
import { setSessionCookie, volunteerDb, volunteerRoute } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 200 ok · 400 invalid · 401 invalid/expired · 403 no_access (rejected) · 429 locked · 503 unavailable
export async function POST(req: NextRequest) {
  return volunteerRoute("verify-code", async () => {
    let body: { email?: string; code?: string };
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 }); }
    if (!body.email || !body.code) return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });

    const result = await verifyVolunteerCode(volunteerDb(), body.email, body.code);
    if (!result.ok) {
      const status = result.error === "locked" ? 429 : result.error === "no_access" ? 403 : 401;
      return NextResponse.json({ ok: false, error: result.error, retry_after_seconds: result.retry_after_seconds }, { status });
    }

    return setSessionCookie(NextResponse.json({ ok: true, volunteer: result.volunteer }), result.cookieToken!, result.sessionExpiresAt!);
  });
}
