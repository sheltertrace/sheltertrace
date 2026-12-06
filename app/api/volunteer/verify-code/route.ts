import { NextRequest, NextResponse } from "next/server";
import { verifyVolunteerCode, SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_COOKIE } from "@/lib/volunteerAuth";
import { volunteerDb, volunteerRoute } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 200 ok · 400 invalid · 401 invalid/expired · 403 inactive · 429 locked · 503 unavailable
export async function POST(req: NextRequest) {
  return volunteerRoute("verify-code", async () => {
    let body: { email?: string; code?: string };
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 }); }
    if (!body.email || !body.code) return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });

    const result = await verifyVolunteerCode(volunteerDb(), body.email, body.code);
    if (!result.ok) {
      const status = result.error === "locked" ? 429 : result.error === "inactive" ? 403 : 401;
      return NextResponse.json({ ok: false, error: result.error, retry_after_seconds: result.retry_after_seconds }, { status });
    }

    const res = NextResponse.json({ ok: true, volunteer: result.volunteer });
    res.cookies.set(SESSION_COOKIE, result.cookieToken!, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
    });
    return res;
  });
}
