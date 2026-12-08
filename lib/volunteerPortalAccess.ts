// SERVER ONLY. Staff control of a volunteer's portal account, from the
// volunteer's record on /volunteers/[id].
//
// Staff manage volunteers as `people` rows (role Volunteer / Volunteer
// (Inactive)); the portal signs in `volunteers` rows. There is no foreign key
// between them: a person's portal account is the volunteers row with the same
// email, in the staff account's customer. A person with no email, or no
// matching row, has no portal account, and the record says so.
//
// Deactivating a volunteer on the record must also deactivate the portal
// account: otherwise a volunteer marked inactive in people could still clock
// in from their phone. Status, not session revocation, does it: an inactive
// volunteer can still sign in and see their hours, but cannot clock in.
import type { SupabaseClient } from "@supabase/supabase-js";
import { checked, exactIlike, liveVolunteerSessions, revokeAllVolunteerSessions } from "./volunteerAuth";

export type PortalAction = "sign_out_everywhere" | "deactivate" | "reactivate";
export const PORTAL_ACTIONS: readonly PortalAction[] = ["sign_out_everywhere", "deactivate", "reactivate"];

export interface PortalAccount {
  volunteer_id: string;
  status: "pending" | "active" | "inactive" | "rejected";
  signed_in_devices: number;
  last_used_at: string | null;
}

/** Why a person has no portal account: no such person, no email on file, or no volunteers row with that email. */
export type NoAccount = "no_person" | "no_email" | "no_account";

const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 100;

export function parsePortalRequest(body: unknown): { person_id: string; action: PortalAction } | null {
  const b = body as { person_id?: unknown; action?: unknown } | null;
  if (!b || !isText(b.person_id) || !PORTAL_ACTIONS.includes(b.action as PortalAction)) return null;
  return { person_id: b.person_id, action: b.action as PortalAction };
}

async function findAccount(db: SupabaseClient, customerId: string, personId: string): Promise<{ id: string; status: PortalAccount["status"] } | NoAccount> {
  const { data: person } = checked(await db.from("people").select("id, email").eq("id", personId).maybeSingle(), "person lookup");
  if (!person) return "no_person";
  const email = ((person as { email?: string | null }).email || "").trim();
  if (!email) return "no_email";
  const { data: rows } = checked(await db.from("volunteers").select("id, status")
    .eq("platform_customer_id", customerId).ilike("email", exactIlike(email)).limit(1), "portal account lookup");
  const v = (rows as { id: string; status: PortalAccount["status"] }[] | null)?.[0];
  return v ?? "no_account";
}

export async function portalAccount(db: SupabaseClient, customerId: string, personId: string, now: Date): Promise<PortalAccount | NoAccount> {
  const a = await findAccount(db, customerId, personId);
  if (typeof a === "string") return a;
  const live = await liveVolunteerSessions(db, a.id, now);
  return { volunteer_id: a.id, status: a.status, signed_in_devices: live.count, last_used_at: live.last_used_at };
}

/**
 * deactivate: active or pending → inactive (can still sign in and see hours, cannot clock in).
 * reactivate: inactive → active. A rejected account is never changed here.
 * sign_out_everywhere: ends every live session; the status is unchanged.
 */
export async function applyPortalAction(db: SupabaseClient, customerId: string, personId: string, action: PortalAction, now: Date):
  Promise<{ ok: true; account: PortalAccount; ended?: number } | { ok: false; reason: NoAccount | "rejected" }> {
  const a = await findAccount(db, customerId, personId);
  if (typeof a === "string") return { ok: false, reason: a };

  let ended: number | undefined;
  if (action === "sign_out_everywhere") {
    ended = await revokeAllVolunteerSessions(db, a.id, now);
  } else {
    if (a.status === "rejected") return { ok: false, reason: "rejected" };
    const next = action === "deactivate" ? "inactive" : "active";
    const from = action === "deactivate" ? ["active", "pending"] : ["inactive"];
    if (from.includes(a.status)) {
      checked(await db.from("volunteers").update({ status: next, updated_at: now.toISOString() })
        .eq("id", a.id).eq("platform_customer_id", customerId), "portal status");
    }
  }
  const account = await portalAccount(db, customerId, personId, now);
  if (typeof account === "string") return { ok: false, reason: account };
  return { ok: true, account, ...(ended !== undefined ? { ended } : {}) };
}
