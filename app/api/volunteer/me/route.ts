import { NextRequest, NextResponse } from "next/server";
import { getVolunteerFromSession, SESSION_COOKIE } from "@/lib/volunteerAuth";
import { volunteerDb, volunteerRoute } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Returns the volunteer regardless of status (pending/active/inactive/rejected) —
// the page decides what to show for each. 401 means no valid session; 503 means
// the session could not be checked, which the page must not show as "signed out".
export async function GET(req: NextRequest) {
  return volunteerRoute("me", async () => {
    const token = req.cookies.get(SESSION_COOKIE)?.value;
    if (!token) return NextResponse.json({ ok: false }, { status: 401 }); // no cookie: signed out, nothing to look up
    const db = volunteerDb();
    const volunteer = await getVolunteerFromSession(db, token);
    if (!volunteer) return NextResponse.json({ ok: false }, { status: 401 });

    // Announcements are shown to signed-in volunteers only. A failed read is reported, not hidden.
    const { data, error } = await db.from("shelter_config").select("config_data").eq("id", 5).maybeSingle();
    if (error) console.error("[volunteer me] announcements:", error.message);
    const announcements = error ? null : ((data as { config_data?: { text?: string } } | null)?.config_data?.text || "");
    return NextResponse.json({ ok: true, volunteer, announcements, announcements_error: !!error });
  });
}
