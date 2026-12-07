// SERVER ONLY. The one sending address for every email the app sends through
// Resend. mail.sheltertrace.com is the domain verified in Resend; nothing else
// may be used as a sender.
import { AGENCY_NAME } from "./shelterInfo";

export const EMAIL_FROM_ADDRESS = "noreply@mail.sheltertrace.com";

/** `Display Name <noreply@mail.sheltertrace.com>`. Defaults to the agency name (Morgan County Animal Services in production). */
export function emailFrom(displayName: string = AGENCY_NAME): string {
  const name = displayName.replace(/[<>"\r\n]/g, "").trim() || AGENCY_NAME;
  return `${name} <${EMAIL_FROM_ADDRESS}>`;
}

/**
 * Logs a send Resend accepted, with its message id, so it can be found in the
 * Resend dashboard. The recipient and subject are not logged (a subject can
 * carry a sign-in code); the id is enough to look both up in Resend.
 */
export function logEmailSent(source: string, kind: string, id: string | null | undefined): void {
  console.log(`[${source}] email accepted by Resend: ${kind}, id ${id ?? "(none returned)"}`);
}

/**
 * Every caller-supplied value interpolated into an email body goes through
 * this, so nothing a request sends can render as markup or break out of an
 * attribute. Numbers and null/undefined are accepted and stringified.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
