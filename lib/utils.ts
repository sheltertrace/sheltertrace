export function genId(): string {
  return Math.random().toString(36).substring(2, 9).toUpperCase();
}

export function formatDate(date: string | Date | null | undefined): string {
  if (!date) return "—";
  const d = typeof date === "string" ? new Date(date + "T00:00:00") : date;
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" });
}

export function formatDateTime(date: string | null | undefined): string {
  if (!date) return "—";
  const d = new Date(date);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-US", { month: "2-digit", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function calcAge(dob: string | null | undefined): string {
  if (!dob) return "";
  const birth = new Date(dob + "T00:00:00");
  const now = new Date();
  const diffMs = now.getTime() - birth.getTime();
  if (diffMs < 0) return "";
  const totalDays = Math.floor(diffMs / 86400000);
  const years = Math.floor(totalDays / 365);
  const months = Math.floor((totalDays % 365) / 30);
  const days = totalDays % 30;
  if (years > 0) return `${years}y ${months}m`;
  if (months > 0) return `${months}m ${days}d`;
  return `${days}d`;
}

// Convert a DOB (ISO YYYY-MM-DD) to a human-readable age estimate string
// used as the initial value for the AgeInput component when DOB is entered.
export function dobToAgeEstimate(dob: string): string {
  if (!dob) return "";
  const birth = new Date(dob + "T00:00:00");
  const now = new Date();
  const totalDays = Math.floor((now.getTime() - birth.getTime()) / 86400000);
  if (totalDays < 0) return "";
  if (totalDays < 14) return `${totalDays} ${totalDays === 1 ? "Day" : "Days"}`;
  const weeks = Math.floor(totalDays / 7);
  if (weeks < 9) return `${weeks} ${weeks === 1 ? "Week" : "Weeks"}`;
  const months = Math.round(totalDays / 30.4);
  if (months < 24) return `${months} ${months === 1 ? "Month" : "Months"}`;
  const years = Math.round(totalDays / 365.25);
  return `${years} ${years === 1 ? "Year" : "Years"}`;
}

// Display an animal age with a ~ prefix for numeric estimates.
// Named presets (Neonate, Unknown, etc.) are shown as-is.
export function displayAge(age: string | null | undefined): string {
  if (!age) return "—";
  if (/^\d/.test(age)) return `~${age}`;
  return age;
}

export function genPid(nextNum: number): string {
  return `PID-${String(nextNum).padStart(5, "0")}`;
}

export function genCitationNumber(): string {
  const year = new Date().getFullYear();
  const seq = Math.floor(Math.random() * 9000) + 1000;
  return `CIT-${year}-${seq}`;
}

export function genReceiptId(): string {
  return `REC-${Date.now().toString(36).toUpperCase()}`;
}

export function today(): string {
  return new Date().toISOString().split("T")[0];
}

// Supabase errors are plain objects, not Error instances.
export function errorMessage(e: unknown): string {
  return (e as { message?: string } | null)?.message || "Unknown error";
}

// The shelter's calendar day (YYYY-MM-DD). today() is UTC and reads as tomorrow
// in the evening. Bare dates pass through unchanged.
export function localDate(d: Date | string = new Date()): string {
  if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
}

export function nowTime(): string {
  const now = new Date();
  return now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}

// 24-hour "HH:mm" — use this (not nowTime) to seed the value of any
// <input type="time">. Native time inputs reject AM/PM strings outright
// ("does not conform to required format HH:mm"); nowTime()'s 12-hour output
// is only safe for human-readable display text (narrative/note timestamps).
export function now24Time(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

// Defensive conversion for a text-input time source that might contain an
// AM/PM suffix (e.g. "4:09 PM") into 24-hour "HH:mm". Returns the input
// unchanged if it doesn't look like a 12-hour AM/PM string.
export function to24HourTime(value: string): string {
  const m = value.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return value;
  let hour = parseInt(m[1], 10);
  const minute = m[2];
  const isPM = m[3].toUpperCase() === "PM";
  if (isPM && hour !== 12) hour += 12;
  if (!isPM && hour === 12) hour = 0;
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

// ── Microchip manufacturer identification ─────────────────────────────────────

export interface ChipId {
  manufacturer: string;
  /** Phone is undefined when manufacturer is completely unknown — do not show a number */
  phone?: string;
  /** true when the prefix definitively maps to one company; false for generic fallbacks */
  certain: boolean;
}

/**
 * Identify the likely manufacturer of a microchip from its number prefix.
 * Based on known ISO 11784/11785 prefix allocations and AVID/HomeAgain ranges.
 * No network call — purely local lookup.
 *
 * Returns null for an empty string.
 * Returns { phone: undefined } when the prefix is genuinely unknown.
 */
export function identifyMicrochip(raw: string): ChipId | null {
  const c = raw.replace(/[\s\-]/g, "").toUpperCase();
  if (!c) return null;

  // ── 9-digit AVID (hexadecimal format) ──────────────────────────────────────
  if (c.length === 9) {
    return { manufacturer: "AVID MicroChip ID", phone: "(800) 336-2843", certain: false };
  }

  // ── 10-digit AVID ──────────────────────────────────────────────────────────
  if (c.length === 10) {
    if (c.startsWith("0A")) {
      return { manufacturer: "AVID MicroChip ID", phone: "(800) 336-2843", certain: true };
    }
    return { manufacturer: "AVID MicroChip ID", phone: "(800) 336-2843", certain: false };
  }

  // ── 15-digit ISO chips ──────────────────────────────────────────────────────
  if (c.length === 15) {
    // 985 sub-ranges — more specific prefixes checked before generic 985
    if (c.startsWith("98510")) return { manufacturer: "Trovan",                 phone: "(800) 336-2843",  certain: true };
    if (c.startsWith("98514")) return { manufacturer: "AKC Reunite",            phone: "(800) 252-7894",  certain: true };
    if (c.startsWith("98515")) return { manufacturer: "Datamars / PetLink",     phone: "(877) 738-5465",  certain: true };
    // 9851x (excl. 98510/98514/98515 already handled above) → AVID range
    if (c.startsWith("9851"))  return { manufacturer: "AVID MicroChip ID",      phone: "(800) 336-2843",  certain: true };
    if (c.startsWith("985"))   return { manufacturer: "ISO Standard",           phone: "(800) 252-2894",  certain: false };

    // 982 sub-ranges
    if (c.startsWith("9820")) return { manufacturer: "24PetWatch (Pethealth)",  phone: "(866) 597-2424",  certain: true };
    if (c.startsWith("9821")) return { manufacturer: "AKC Reunite",             phone: "(800) 252-7894",  certain: true };
    if (c.startsWith("9822")) return { manufacturer: "HomeAgain (Merck)",       phone: "(888) 466-3242",  certain: true };
    if (c.startsWith("9823")) return { manufacturer: "Nanochip ID",             phone: "(800) 434-2843",  certain: true };
    if (c.startsWith("982"))  return { manufacturer: "24PetWatch (Pethealth)",  phone: "(866) 597-2424",  certain: true };

    if (c.startsWith("981"))  return { manufacturer: "HomeAgain (Merck)",       phone: "(888) 466-3242",  certain: true };
    if (c.startsWith("991"))  return { manufacturer: "HomeAgain (Merck)",       phone: "(888) 466-3242",  certain: true };
    if (c.startsWith("956"))  return { manufacturer: "AKC Reunite",             phone: "(800) 252-7894",  certain: true };
    if (c.startsWith("900"))  return { manufacturer: "Datamars / PetLink",      phone: "(877) 738-5465",  certain: true };
  }

  // Prefix doesn't match any known pattern — return no phone number
  return { manufacturer: "Unknown manufacturer", phone: undefined, certain: false };
}

export function currencyFmt(amount: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}

export function hasPermission(permissions: string[], required: string): boolean {
  return permissions.includes("all") || permissions.includes(required);
}

// ── Animal classification helpers ─────────────────────────────────────────────

// All statuses — from both native ShelterTrace and ShelterBuddy — that mean
// "the animal is physically present in the building."
// Purposely a WHITELIST so unknown outcome statuses from imported data are
// automatically excluded without needing to enumerate them all.
export const IN_SHELTER_STATUSES = new Set([
  // Native ShelterTrace
  "Available", "Medical Hold", "Quarantine", "Pending", "Boarding", "Confiscated",
  // ShelterBuddy / legacy import equivalents
  "Stray Hold", "Hold", "Available For Adoption", "Impounded", "Impound", "Medical",
  "Hold - Bite", "Hold - Court", "Hold - Cruelty", "Hold - Owner Requested",
]);

// Statuses that mean the animal is physically outside the building (foster placements).
// We keep "Foster" separate so the kennel floorplan hides fostered animals but
// they are still counted as active shelter records.
export const FOSTER_STATUSES = new Set(["Foster", "In Foster"]);

// Returns true for animals imported from an external system (e.g. ShelterBuddy).
// Checks import_source field first; falls back to SB- prefix on id/shelter_tag/bar_code
// for cases where the add_import_source migration hasn't been run yet.
export function isImported(animal: {
  import_source?: string | null;
  shelter_tag?: string | null;
  id?: string;
  bar_code?: string | null;
}): boolean {
  if (animal.import_source) return true;
  if (animal.shelter_tag?.startsWith("SB-")) return true;
  if (animal.id?.startsWith("SB-")) return true;
  if (animal.bar_code?.startsWith("SB-")) return true;
  return false;
}

// Returns true for animals with an active in-shelter status (not imported, not outcome).
export function isCurrentlySheltered(animal: {
  import_source?: string | null;
  shelter_tag?: string | null;
  id?: string;
  bar_code?: string | null;
  status: string;
}): boolean {
  return !isImported(animal) && IN_SHELTER_STATUSES.has(animal.status);
}

// Single source of truth for "is this status an in-care population status."
// Every animal-count surface (dashboard "Current Animals", the Animals page
// tabs, the GDA report's Beginning/Ending counts, etc.) must call this
// instead of re-checking IN_SHELTER_STATUSES directly, so they can't drift
// out of sync with each other again.
export function isInCareStatus(status: string): boolean {
  return IN_SHELTER_STATUSES.has(status);
}
