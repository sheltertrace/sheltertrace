// Every staff role that exists, exactly as stored in staff_accounts.role.
//
// Gates must use hasRole(). Its arguments are typed, so a role that is not in
// this list does not compile, and matching is exact: substring checks let
// "Clinic Admin" pass as an administrator. scripts/check-roles.mjs fails the
// production build if an entry here matches no staff account.
import { IS_DEMO } from "./demo";

export const STAFF_ROLES = [
  "Administrator",
  "Animal Care Tech",
  "Auxiliary Officer / Volunteer Coordinator",
  "Clinic Admin",
  "Officer",
  "Vet Tech",
  "Veterinarian",
  "Volunteer",
] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

// Roles whose holders work calls in the field.
export const FIELD_ROLES: readonly StaffRole[] = ["Officer", "Auxiliary Officer / Volunteer Coordinator"];

// Who may email a citation to a violator. /api/send-citation-email enforces
// this list server-side; the buttons use canSendCitationEmail() to match.
export const CITATION_EMAIL_ROLES: readonly StaffRole[] = ["Administrator", ...FIELD_ROLES];

export function canSendCitationEmail(user: { role?: string | null } | null | undefined): boolean {
  return hasRole(user, ...CITATION_EMAIL_ROLES);
}

// The demo site has its own database with its own officer title.
const DEMO_ALIASES: Record<string, StaffRole> = { "Animal Control Officer": "Officer" };

export function hasRole(user: { role?: string | null } | null | undefined, ...roles: readonly StaffRole[]): boolean {
  const stored = user?.role || "";
  const role = IS_DEMO ? DEMO_ALIASES[stored] ?? stored : stored;
  return (roles as readonly string[]).includes(role);
}

export const ROLE_COLORS: Record<StaffRole, string> = {
  "Administrator": "#ef4444",
  "Animal Care Tech": "#8b5cf6",
  "Auxiliary Officer / Volunteer Coordinator": "#0ea5e9",
  "Clinic Admin": "#6366f1",
  "Officer": "#3b82f6",
  "Vet Tech": "#22c55e",
  "Veterinarian": "#16a34a",
  "Volunteer": "#f97316",
};
