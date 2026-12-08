// Spay/neuter, rabies and intake status: the one place that decides what an
// animal's record says. Pure functions only (no database, no browser APIs), so
// every page, printout and test reads the same answer.
//
// animals.fixed is THREE-state. NULL means nobody recorded it, which is not the
// same as "not altered": treating it as "No" has already put altered animals in
// line for a second surgery. Never test it for truthiness; use these helpers.

export type FixedValue = boolean | null | undefined;
export type FixedState = "altered" | "not_altered" | "unknown";

/** Strict: only a real true/false is known. */
export function fixedState(fixed: FixedValue): FixedState {
  if (fixed === true) return "altered";
  if (fixed === false) return "not_altered";
  return "unknown";
}

/** "Yes" / "No" / "Unknown" (or the caller's wording for each state). */
export function fixedLabel(fixed: FixedValue, words: Partial<Record<FixedState, string>> = {}): string {
  const s = fixedState(fixed);
  return words[s] ?? { altered: "Yes", not_altered: "No", unknown: "Unknown" }[s];
}

export const FIXED_CHOICES = ["Unknown", "Yes", "No"] as const;
export type FixedChoice = (typeof FIXED_CHOICES)[number];

/** The select value for a stored fixed. */
export function fixedToChoice(fixed: FixedValue): FixedChoice {
  return fixedLabel(fixed) as FixedChoice;
}

/** What a select choice saves. "Unknown" (or anything else) saves NULL, never false. */
export function fixedFromChoice(choice: string): boolean | null {
  if (choice === "Yes") return true;
  if (choice === "No") return false;
  return null;
}

/** Field intake's alteration radio. Only Intact is a recorded "not altered". */
export function fixedFromAlteration(alteration: string): boolean | null {
  if (alteration === "Spayed" || alteration === "Neutered") return true;
  if (alteration === "Intact") return false;
  return null;
}

// ── Rabies ───────────────────────────────────────────────────────────────────

/**
 * current  - a given vaccination or a tag whose expiry is today or later
 * expired  - every dated vaccination/tag has expired
 * unknown  - there is rabies information, but not enough to say it is current
 *            (a tag with no expiry, a record with no status, or a record with no date)
 * none     - no rabies vaccination given and no tag recorded
 */
export type RabiesState = "current" | "expired" | "unknown" | "none";

export interface RabiesAnimal { rabies_tag?: string | null; rabies_expiry?: string | null }
export interface RabiesVaccination { type?: string | null; description?: string | null; status?: string | null; date?: string | null; next_due?: string | null }

/** Statuses that mean the vaccine was actually given. "Scheduled" and "Pending" were not. */
export const GIVEN_STATUSES = new Set(["Administered", "Completed"]);
/** Statuses that mean the vaccine was not given (yet). They are no evidence either way. */
const NOT_GIVEN_STATUSES = new Set(["Scheduled", "Pending", "Cancelled", "Declined"]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

/** One year after a YYYY-MM-DD date: the shortest validity of any rabies vaccine. */
export function oneYearAfter(date: string): string {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y + 1, m - 1, d)).toISOString().slice(0, 10);
}

export function isRabiesVaccination(r: RabiesVaccination): boolean {
  return r.type === "Vaccination" && /rabies/i.test(r.description ?? "");
}

/**
 * `today` is the shelter's date, YYYY-MM-DD. A vaccination with no next-due
 * date counts for one year from the day it was given (the shortest validity of
 * any rabies vaccine); a 3-year vaccine must have its next-due date entered to
 * count longer.
 */
export function rabiesState(animal: RabiesAnimal, records: RabiesVaccination[], today: string): RabiesState {
  const expiries: string[] = [];
  let unknown = false;

  const tag = (animal.rabies_tag ?? "").trim();
  if (tag) {
    if (animal.rabies_expiry && DATE_RE.test(animal.rabies_expiry)) expiries.push(animal.rabies_expiry.slice(0, 10));
    else unknown = true;
  }
  for (const r of records) {
    if (!isRabiesVaccination(r)) continue;
    const status = (r.status ?? "").trim();
    if (NOT_GIVEN_STATUSES.has(status)) continue;
    if (!GIVEN_STATUSES.has(status)) { unknown = true; continue; }
    if (r.next_due && DATE_RE.test(r.next_due)) expiries.push(r.next_due.slice(0, 10));
    else if (r.date && DATE_RE.test(r.date)) expiries.push(oneYearAfter(r.date));
    else unknown = true;
  }

  if (expiries.some((e) => e >= today)) return "current";
  if (unknown) return "unknown";
  if (expiries.length) return "expired";
  return "none";
}

// ── Intake ───────────────────────────────────────────────────────────────────

/** NULL intake_completed_at: nobody finished this animal's intake (existing animals were backfilled by the migration). */
export function intakeIncomplete(a: { intake_completed_at?: string | null }): boolean {
  return !a.intake_completed_at;
}

// ── A kennel with more than one animal shows its most urgent state ───────────

const RABIES_URGENCY: RabiesState[] = ["expired", "none", "unknown", "current"];
const FIXED_URGENCY: FixedState[] = ["unknown", "not_altered", "altered"];

export function worstRabies(states: RabiesState[]): RabiesState | null {
  return states.length ? RABIES_URGENCY.find((s) => states.includes(s))! : null;
}
export function worstFixed(states: FixedState[]): FixedState | null {
  return states.length ? FIXED_URGENCY.find((s) => states.includes(s))! : null;
}

// ── Badge text: a symbol in every state, so no state depends on colour ───────

export const FIXED_BADGE: Record<FixedState, { short: string; long: string }> = {
  altered: { short: "S/N✓", long: "S/N✓ Altered" },
  not_altered: { short: "S/N✗", long: "S/N✗ Not altered" },
  unknown: { short: "S/N?", long: "S/N? Unknown" },
};

export const RABIES_BADGE: Record<RabiesState, { short: string; long: string }> = {
  current: { short: "R✓", long: "R✓ Current" },
  expired: { short: "R✗", long: "R✗ Expired" },
  unknown: { short: "R?", long: "R? Verify" },
  none: { short: "R–", long: "R– No record" },
};

export const INTAKE_BADGE = { short: "IN!", long: "IN! Intake not complete" };
