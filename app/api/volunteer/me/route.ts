import { NextRequest, NextResponse } from "next/server";
import { canClockIn, SESSION_COOKIE } from "@/lib/volunteerAuth";
import { signedInVolunteer, volunteerDb, volunteerRoute, withRenewedCookie } from "@/lib/volunteerServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Returns the volunteer (active, inactive or pending; a rejected volunteer has
// no session) and what they may do. The page decides what to show for each.
// 401 means no valid session; 503 means the session could not be checked,
// which the page must not show as "signed out". Opening the portal is a use:
// it extends the session (and its cookie) at most once a day.
export async function GET(req: NextRequest) {
  return volunteerRoute("me", async () => {
    if (!req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.json({ ok: false }, { status: 401 }); // no cookie: signed out, nothing to look up
    const db = volunteerDb();
    const s = await signedInVolunteer(req, db);
    if (!s) return NextResponse.json({ ok: false }, { status: 401 });
    const volunteer = s.volunteer;

    // Announcements are shown to signed-in volunteers only. A failed read is reported, not hidden.
    const { data, error } = await db.from("shelter_config").select("config_data").eq("id", 5).maybeSingle();
    if (error) console.error("[volunteer me] announcements:", error.message);
    const announcements = error ? null : ((data as { config_data?: { text?: string } } | null)?.config_data?.text || "");
    return withRenewedCookie(NextResponse.json({ ok: true, volunteer, can_clock_in: canClockIn(volunteer.status), announcements, announcements_error: !!error }), s);
  });
}
