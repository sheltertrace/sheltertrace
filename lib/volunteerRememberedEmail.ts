// The volunteer portal remembers the email address of the last successful
// sign-in on this device, so signing back in is one tap plus six digits.
//
// Only the email is ever stored here — never the session token (that lives in
// an httpOnly cookie the page cannot read) and never a sign-in code. Storage can
// be missing or throw (private browsing, storage disabled, quota): every access
// is wrapped, and failure just means nothing is remembered.
//
// Cleared by "Not you?" and by "Sign out everywhere" (a lost phone). A plain
// sign-out keeps it: it is the volunteer's own phone.

export const REMEMBERED_EMAIL_KEY = "sheltertrace.volunteer.email";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(s?: StorageLike | null): StorageLike | null {
  if (s !== undefined) return s;
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // some browsers throw on merely reading window.localStorage
  }
}

/** A plausible single email address, or null. Guards against storing (or pre-filling) anything else. */
export function cleanEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

export function getRememberedEmail(s?: StorageLike | null): string | null {
  try {
    return cleanEmail(storage(s)?.getItem(REMEMBERED_EMAIL_KEY));
  } catch {
    return null;
  }
}

export function rememberEmail(email: string, s?: StorageLike | null): void {
  const v = cleanEmail(email);
  if (!v) return;
  try {
    storage(s)?.setItem(REMEMBERED_EMAIL_KEY, v);
  } catch {
    /* private browsing / quota: nothing remembered, sign-in still works */
  }
}

export function forgetEmail(s?: StorageLike | null): void {
  try {
    storage(s)?.removeItem(REMEMBERED_EMAIL_KEY);
  } catch {
    /* nothing to clear if storage is unavailable */
  }
}
