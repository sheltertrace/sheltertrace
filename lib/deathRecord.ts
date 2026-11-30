// Died in Care: form options, validation, and exactly what gets written.
import type { Animal } from "./types";
import type { UpdateOf } from "./data";

export const DEATH_CAUSES = ["Natural Causes", "Illness / Disease", "Injury", "Congenital / Birth Defect", "Unknown", "Other"];
export const DEATH_LOCATIONS = ["In Kennel", "During Medical Treatment", "In Foster Care", "During Transport", "Other"];
export const BODY_DISPOSITIONS = ["Cremated", "Individual Cremation", "Owner Claimed", "Buried on Premises", "Sent to Vet for Necropsy", "Other"];

export interface DiedInCareData {
  death_date: string;
  death_time: string;
  death_time_unknown: boolean;
  cause_of_death: string;
  cause_of_death_other: string;
  death_location: string;
  death_notes: string;
  body_disposition: string;
  death_attending_staff: string;
  vet_contacted: "" | "yes" | "no";
  vet_name: string;
}

export function validateDeath(d: DiedInCareData, todayLocal: string): string[] {
  const errs: string[] = [];
  if (!d.death_date) errs.push("Date of death is required");
  else if (d.death_date > todayLocal) errs.push("Date of death cannot be in the future");
  if (!d.cause_of_death) errs.push("Cause of death is required");
  if (d.cause_of_death === "Other" && !d.cause_of_death_other.trim()) errs.push("Explain the cause of death when choosing Other");
  if (!d.death_location) errs.push("Location is required");
  if (d.death_notes.trim().length < 20) errs.push("Detailed notes must be at least 20 characters");
  if (!d.body_disposition) errs.push("Body disposition is required");
  if (!d.death_attending_staff.trim()) errs.push("Attending staff is required");
  if (!d.vet_contacted) errs.push("Answer whether a veterinarian was contacted");
  if (d.vet_contacted === "yes" && !d.vet_name.trim()) errs.push("Vet name is required when a vet was contacted");
  return errs;
}

// Only the keys this action sets. Time is null both when unknown and when left
// blank; death_time_unknown is what tells those two apart.
export function buildDeathUpdate(d: DiedInCareData, recordedBy: string, now: Date): UpdateOf<Animal> {
  return {
    status: "Died in Care",
    sub_status: null,
    kennel: null,
    show_on_website: false,
    death_date: d.death_date,
    death_time: d.death_time_unknown ? null : d.death_time || null,
    death_time_unknown: d.death_time_unknown,
    cause_of_death: d.cause_of_death,
    cause_of_death_other: d.cause_of_death === "Other" ? d.cause_of_death_other.trim() : null,
    death_location: d.death_location,
    death_notes: d.death_notes.trim(),
    body_disposition: d.body_disposition,
    death_attending_staff: d.death_attending_staff.trim(),
    death_vet_contacted: d.vet_contacted === "yes",
    death_vet_name: d.vet_contacted === "yes" ? d.vet_name.trim() : null,
    death_recorded_by: recordedBy,
    death_recorded_at: now.toISOString(),
    updated_by: recordedBy,
  };
}

export function deathTimeLabel(a: Pick<Animal, "death_time" | "death_time_unknown">): string {
  if (a.death_time_unknown) return "Unknown / found deceased";
  return a.death_time ? a.death_time.slice(0, 5) : "Not recorded";
}

export function deathNoteText(u: UpdateOf<Animal>): string {
  return [
    "✝ DIED IN CARE",
    `Date: ${u.death_date}  Time: ${deathTimeLabel({ death_time: u.death_time ?? undefined, death_time_unknown: u.death_time_unknown ?? undefined })}`,
    `Cause: ${u.cause_of_death}${u.cause_of_death_other ? ` (${u.cause_of_death_other})` : ""}`,
    `Location: ${u.death_location}`,
    `Disposition: ${u.body_disposition}`,
    `Attending staff: ${u.death_attending_staff}`,
    `Recorded by: ${u.death_recorded_by}`,
    `Vet contacted: ${u.death_vet_contacted ? u.death_vet_name : "No"}`,
    "",
    u.death_notes,
  ].join("\n");
}

// A death record is final outside the correction path.
export function isDeceased(a: { status: string }): boolean {
  return a.status === "Died in Care" || a.status === "Euthanized";
}
