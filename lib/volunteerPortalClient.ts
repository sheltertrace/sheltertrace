"use client";
// Staff pages → /api/volunteer/staff/portal. No Supabase client and no
// server module here: the route checks the signed staff session and role.
//
// Deactivate/reactivate on a volunteer's record changes two things: the
// people row (role Volunteer / Volunteer (Inactive), what staff pages show)
// and the portal account's status (what decides whether they can clock in).
// Deactivate does the portal first and stops if that fails, so a volunteer is
// never shown as inactive while still able to clock in.
import { getSessionToken } from "./auth";
import { updatePerson } from "./data";
import { ACTIVE_VOLUNTEER_ROLE, INACTIVE_VOLUNTEER_ROLE } from "./volunteerRoster";
import type { Person } from "./types";

export interface PortalAccountView {
  volunteer_id: string;
  status: "pending" | "active" | "inactive" | "rejected";
  signed_in_devices: number;
  last_used_at: string | null;
}
export type PortalReason = "no_person" | "no_email" | "no_account" | "rejected";

export async function portalApi(body?: unknown, personId?: string): Promise<{ status: number; data: Record<string, unknown> | null }> {
  try {
    const url = body === undefined ? `/api/volunteer/staff/portal?person_id=${encodeURIComponent(personId || "")}` : "/api/volunteer/staff/portal";
    const r = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", "x-staff-token": getSessionToken() || "" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    let data: Record<string, unknown> | null = null;
    try { data = await r.json(); } catch { data = null; }
    return { status: r.status, data };
  } catch {
    return { status: 0, data: null };
  }
}

export function portalErrorText(status: number, data: Record<string, unknown> | null): string {
  if (status === 0) return "Couldn't reach the server. Check the connection and try again.";
  if (status === 401) return "Your session has expired. Sign in again.";
  if (status === 403) return String(data?.error || "Your role can't manage volunteer portal access.");
  return `The volunteer portal account couldn't be updated right now (HTTP ${status}). Try again in a minute.`;
}

export function noAccountText(reason: PortalReason | string): string {
  if (reason === "no_email") return "No email on file, so no volunteer portal account.";
  if (reason === "rejected") return "Their portal account was rejected; it has no access and was not changed.";
  return "No volunteer portal account uses this email.";
}

/** No portal account to update: deactivation of the person alone is complete. */
const nothingToSync = (status: number, data: Record<string, unknown> | null) =>
  status === 404 && ["no_email", "no_account", "no_person"].includes(String(data?.reason));

/**
 * Sets a volunteer active or inactive on their record and in the portal.
 * error: nothing changed (or, after the portal step, the record could not be updated — said so).
 * warning: the record changed, but the portal account did not follow.
 */
export async function setVolunteerActive(person: Person, active: boolean): Promise<{ person: Person; error?: string; warning?: string }> {
  if (!active) {
    const r = await portalApi({ person_id: person.id, action: "deactivate" });
    if (!(r.status === 200 && r.data?.ok) && !nothingToSync(r.status, r.data) && r.data?.reason !== "rejected") {
      return { person, error: `Not deactivated. ${portalErrorText(r.status, r.data)}` };
    }
    try {
      return { person: await updatePerson(person.id, { role: INACTIVE_VOLUNTEER_ROLE }) };
    } catch (e) {
      return { person, error: `Their portal access is now inactive (no clock-in), but this record couldn't be updated: ${e instanceof Error ? e.message : String(e)}. Try again.` };
    }
  }
  let updated: Person;
  try {
    updated = await updatePerson(person.id, { role: ACTIVE_VOLUNTEER_ROLE });
  } catch (e) {
    return { person, error: `Not reactivated: ${e instanceof Error ? e.message : String(e)}` };
  }
  const r = await portalApi({ person_id: person.id, action: "reactivate" });
  if (r.status === 200 && r.data?.ok) return { person: updated };
  if (nothingToSync(r.status, r.data)) return { person: updated };
  if (r.data?.reason === "rejected") return { person: updated, warning: `Reactivated here. ${noAccountText("rejected")}` };
  return { person: updated, warning: `Reactivated here, but their portal account is still inactive, so they can't clock in from their phone. ${portalErrorText(r.status, r.data)}` };
}
