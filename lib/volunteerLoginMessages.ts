// What the volunteer sees for every response the /api/volunteer/* routes can
// give. Pure, so each case is tested. Nothing here may claim an email is or is
// not on file: the sign-in page is public, and that would let anyone check
// whether a person volunteers at the shelter.

export type LoginStep = "request" | "verify" | "session" | "logout";

export interface LoginResponse {
  status: number;          // HTTP status; 0 when the request never reached the server
  body?: { ok?: boolean; error?: string; retry_after_seconds?: number } | null;
}

const minutes = (s?: number) => {
  const m = Math.max(1, Math.ceil((s ?? 3600) / 60));
  return m === 1 ? "1 minute" : `${m} minutes`;
};

export const NETWORK_ERROR = "We couldn't reach the server. Check your internet connection and try again.";
export const UNAVAILABLE = "Volunteer sign-in isn't working right now. Please try again in a few minutes, or contact the volunteer coordinator.";

export const CODE_SENT = (email: string) =>
  `If ${email} belongs to a volunteer account, we've emailed it a 6-digit code. It expires in 10 minutes.`;

export const NO_CODE_HELP =
  "No email after a few minutes? Check your spam folder. If it still hasn't arrived, the address may not be the one on file " +
  "with the shelter — try the address you volunteered with, or contact the volunteer coordinator.";

/** null means success: move on. */
export function loginErrorMessage(step: LoginStep, res: LoginResponse): string | null {
  if (res.status === 0) return NETWORK_ERROR;
  const error = res.body?.error;
  if (res.status >= 200 && res.status < 300 && res.body?.ok !== false) return null;
  // The cookie is always cleared on sign-out; only the server-side end is in doubt.
  if (step === "logout") return "You're signed out on this device, but the server couldn't confirm it. If this phone may be lost or shared, sign in again and use \"Sign out everywhere\", or contact the volunteer coordinator.";
  if (res.status === 503 || error === "unavailable") return UNAVAILABLE;

  if (step === "request") {
    if (error === "invalid_email") return "That doesn't look like an email address. Check it and try again.";
    if (error === "rate_limited") return `Too many code requests. Please wait ${minutes(res.body?.retry_after_seconds)} and try again.`;
    if (error === "email_failed") return "We couldn't send the email. Please try again in a few minutes, or contact the volunteer coordinator.";
  }
  if (step === "verify") {
    if (error === "expired") return "That code has expired. Request a new code.";
    if (error === "locked") return `Too many wrong attempts. Sign-in is locked for ${minutes(res.body?.retry_after_seconds)}. Wait, then request a new code.`;
    if (error === "no_access") return "This email can't be used to sign in to the volunteer portal. Please contact the volunteer coordinator.";
    if (error === "invalid") return "That code isn't right, or a newer code has replaced it. Check your most recent email and try again.";
  }
  if (step === "session" && res.status === 401) return null; // simply not signed in
  return `Something went wrong (error ${res.status}). Please try again, or contact the volunteer coordinator.`;
}

/** Shown after sign-in, by account status. null means the portal can be used in full. */
export function accountStatusMessage(status: string): string | null {
  if (status === "active") return null;
  if (status === "pending") return "Your volunteer account is waiting for approval. The volunteer coordinator will contact you.";
  if (status === "inactive") return "Your volunteer account is inactive, so you can't clock in. Your recorded hours are below. To volunteer again, contact the volunteer coordinator.";
  return "This account can't use the volunteer portal. Please contact the volunteer coordinator.";
}

/** Inactive volunteers keep read access to their own hours (proof of service); pending ones have none yet. */
export function showsHours(status: string): boolean {
  return status === "active" || status === "inactive";
}

export const SIGN_OUT_EVERYWHERE_FAILED =
  "We couldn't sign you out everywhere. You're still signed in on this device. Check your connection and try again, or contact the volunteer coordinator.";
