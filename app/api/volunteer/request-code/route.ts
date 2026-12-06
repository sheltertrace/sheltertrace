import { NextRequest, NextResponse } from "next/server";
import { requestVolunteerCode } from "@/lib/volunteerAuth";
import { volunteerDb, volunteerRoute } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || req.headers.get("x-real-ip")
    || "unknown";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 200 ok · 400 invalid_email · 429 rate_limited · 502 email_failed · 503 unavailable
export async function POST(req: NextRequest) {
  return volunteerRoute("request-code", async () => {
    let body: { email?: string };
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "invalid_email" }, { status: 400 }); }

    const email = (body.email || "").trim();
    if (!EMAIL_RE.test(email)) {
      // A malformed email isn't an enumeration signal (it never reached a lookup) — fine to say so.
      return NextResponse.json({ ok: false, error: "invalid_email" }, { status: 400 });
    }

    const result = await requestVolunteerCode(volunteerDb(), email, clientIp(req));
    const status = result.ok ? 200 : result.error === "rate_limited" ? 429 : 502;
    return NextResponse.json(result, { status });
  });
}
