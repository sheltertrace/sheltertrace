// The one client entry point for correcting protected animal fields. The
// database verifies the session, role and reason, and writes the history; to
// move this behind a server route, replace the two rpc calls and nothing else.
import { supabase } from "./supabase";
import { getSessionToken } from "./auth";
import type { Animal } from "./types";

export interface RecordCorrection {
  id: number;
  animal_id: string;
  corrected_at: string;
  corrected_by_name: string;
  reason: string;
  original_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
}

const MESSAGES: Record<string, string> = {
  session: "Your session has expired. Sign in again.",
  forbidden: "Only an Administrator can correct this record.",
  reason_required: "A reason of at least 10 characters is required.",
  required_field_blank: "Date, cause, location, notes, disposition and recorded-by cannot be blank.",
  cause_other_required: "Explain the cause of death when choosing Other.",
  euthanasia_reason_required: "A euthanasia reason is required.",
  no_change: "Nothing was changed.",
  no_death_record: "This animal has no death record to correct.",
  status_not_correctable: "The status cannot be corrected to that value.",
};

type Result = { ok: boolean; error?: string; animal?: Animal; corrections?: RecordCorrection[] };

async function call(fn: string, args: Record<string, unknown>): Promise<Result> {
  const { data, error } = await supabase.rpc(fn, { p_token: getSessionToken(), ...args });
  if (error) throw error;
  const r = data as Result;
  if (!r?.ok) throw new Error(MESSAGES[r?.error || ""] || `Correction rejected (${r?.error || "unknown"}).`);
  return r;
}

export async function correctAnimalRecord(animalId: string, changes: Record<string, unknown>, reason: string): Promise<Animal> {
  return (await call("correct_animal_record", { p_animal_id: animalId, p_changes: changes, p_reason: reason })).animal as Animal;
}

export async function fetchRecordCorrections(animalId: string): Promise<RecordCorrection[]> {
  return (await call("get_animal_record_corrections", { p_animal_id: animalId })).corrections || [];
}

// Only fields that were actually edited are sent.
export function correctionChanges(before: Record<string, string | boolean>, after: Record<string, string | boolean>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (after[k] === before[k]) continue;
    const v = after[k];
    out[k] = k === "death_vet_contacted" ? (v === "" ? null : v === "yes") : v === "" ? null : v;
  }
  return out;
}
