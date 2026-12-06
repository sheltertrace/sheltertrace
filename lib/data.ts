"use client";
import { supabase } from "./supabase";
import type { Animal, Person, MedicalRecord, DispatchCall, Citation, Receipt, AdoptionRecord, Officer, DispositionEntry, MicrochipRegistration, MicrochipSearch, FosterPlacement, FosterUpdate, FosterCheckin, FosterApplication, FosterSupplyRequest, LostFoundReport, LostFoundMatch, PetLicense, CitizenReport, DrugInventory, EuthanasiaLog, DrugReconciliation, PersonNote, WitnessStatement, NarrativeEntry, StaffAccount } from "./types";
import type { IdexxConfig } from "./idexx";
import { stripIdexxSecrets } from "./idexxConfig";
import { hasRole } from "./roles";
import { animalPlatformCustomerId } from "./tenancy";
import { ACTIVE_VOLUNTEER_ROLE, INACTIVE_VOLUNTEER_ROLE, type RosterPerson } from "./volunteerRoster";
import { keepUnsavedMove, keepUnsavedNote, type KennelMoveRow, type NoteRow } from "./unsavedNotes";
import { errorMessage, genId, genReceiptId, today, nowTime, IN_SHELTER_STATUSES, FOSTER_STATUSES } from "./utils";
import { IS_DEMO, getDemoSessionId } from "./demo";
import { CURRENT_USER_KEY, getCurrentUser } from "./auth";
import { nullifyEmptyDates, nullifyEmptyBooleans } from "./sanitize";
import { uploadStaffFile, deleteStaffFiles, extractStoragePath } from "./staffStorage";

// Optional DATE columns per table — empty strings must become null for Postgres.
const ANIMAL_DATE_FIELDS = [
  "dob", "microchip_date", "rabies_expiry", "available_date",
  "transfer_due", "spay_neuter_due", "transfer_date",
  "hold_start_date", "hold_end_date", "death_date", "assessment_date",
] as const;
// BOOLEAN columns — empty strings must become null/false, never sent as "".
const ANIMAL_BOOL_FIELDS = [
  "fixed", "is_cruelty_case", "is_dangerous", "show_on_website",
  "finder_wants_if_unclaimed", "finder_wants_adoption_contact",
  "statement_of_surrender_acknowledged",
  "condition_visible_injury", "condition_signs_of_illness",
  "condition_parasites_observed", "condition_pregnant_nursing",
  "behavior_friendly", "behavior_fearful_skittish",
  "behavior_aggressive", "behavior_feral_unhandleable",
] as const;
const PERSON_DATE_FIELDS = ["dob"] as const;
const CITATION_DATE_FIELDS = ["date", "court_date", "due_date", "violator_dob"] as const;
const FOSTER_DATE_FIELDS = ["start_date", "expected_return_date", "actual_return_date"] as const;
const LICENSE_DATE_FIELDS = ["issue_date", "expiration_date", "rabies_expiration_date"] as const;
const VOLUNTEER_APP_DATE_FIELDS = ["dob"] as const;
const VOLUNTEER_APP_BOOL_FIELDS = ["has_animals", "agree_to_terms", "agree_to_conduct"] as const;
const DISPATCH_CALL_PERSON_DATE_FIELDS = ["dob"] as const;
const DISPATCH_CALL_PERSON_BOOL_FIELDS = ["skipped"] as const;

// Helper: in demo mode, return { demo_session_id } so that newly-created
// records are tagged with the current session and can be cleaned up on reset.
// Returns {} in production so no extra fields are ever sent.
function demoTag(): Record<string, string> {
  if (!IS_DEMO) return {};
  const id = getDemoSessionId();
  return id ? { demo_session_id: id } : {};
}

// ── Safe field parsers (Supabase may return TEXT instead of array/JSON) ───────

/** Returns a string[] regardless of whether the DB stored it as TEXT, JSON array, or actual array. */
export function safeArray(value: unknown): string[] {
  if (Array.isArray(value)) return value as string[];
  if (typeof value === "string" && value.trim().startsWith("[")) {
    try { const p = JSON.parse(value); if (Array.isArray(p)) return p as string[]; } catch { /* fall through */ }
  }
  if (typeof value === "string" && value.trim()) return value.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

/** Joins an animal_names field safely — handles string, array, or null. */
export function safeAnimalNames(value: unknown, limit?: number): string {
  if (!value) return "N/A";
  const arr = typeof value === "string" && !value.trim().startsWith("[")
    ? value.split(",").map((s) => s.trim()).filter(Boolean)
    : safeArray(value);
  if (!arr.length) return typeof value === "string" && value.trim() ? value : "N/A";
  const shown = limit ? arr.slice(0, limit) : arr;
  return shown.join(", ") + (limit && arr.length > limit ? "…" : "");
}

/** Parses a JSONB/TEXT field that should be an array of objects. */
export function safeJsonArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value as Record<string, unknown>[];
  if (typeof value === "string" && value.trim().startsWith("[")) {
    try { const p = JSON.parse(value); if (Array.isArray(p)) return p as Record<string, unknown>[]; } catch { /* fall through */ }
  }
  return [];
}

/** Parses a JSONB/TEXT field that should be a single object. */
export function safeJsonObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try { return JSON.parse(value) as Record<string, unknown>; } catch { /* fall through */ }
  }
  return null;
}

// ── Animals ──────────────────────────────────────────────────────────────────
// Heavy: every column of every non-clinic animal. Prefer a purpose-built query
// (fetchFloorplanAnimals, fetchAnimalSummaries). Throws on error — returning
// the pages read so far would make a timeout look like an empty shelter.
export async function fetchAnimals(): Promise<Animal[]> {
  const PAGE = 250;
  const all: Animal[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await supabase
      .from("animals")
      .select("*")
      .neq("intake_type", "Clinic") // Clinic visits live in /clinic, not the main list
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...(data as Animal[]));
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return all;
}

// NOTE: animals.import_source does not exist in production (checked
// 2026-11-30). Do not select or filter on it; isImported() falls back to the
// SB- prefix on id / shelter_tag / bar_code.

/** Dashboard counts and alert list only. */
export type AnimalSummary = Pick<Animal, "id" | "name" | "species" | "status" | "kennel" | "intake_date" | "shelter_tag" | "bar_code">;

export async function fetchAnimalSummaries(): Promise<AnimalSummary[]> {
  const PAGE = 1000;
  const all: AnimalSummary[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from("animals")
      .select("id, name, species, status, kennel, intake_date, shelter_tag, bar_code")
      .neq("intake_type", "Clinic")
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    all.push(...((data as AnimalSummary[]) || []));
    if (!data || data.length < PAGE) return all;
  }
}

/** What the kennel floorplan and its Unassigned list render. */
export type FloorplanAnimal = Pick<Animal, "id" | "name" | "species" | "breed" | "status" | "kennel" | "rabies_tag" | "shelter_tag" | "bar_code">;

// In-care animals only. Unkennelled animals are included because the page's
// Unassigned list is built from them; unkennelled SB- imports never appear
// there, so they are excluded here too.
export async function fetchFloorplanAnimals(): Promise<FloorplanAnimal[]> {
  const { data, error, count } = await supabase
    .from("animals")
    .select("id, name, species, breed, status, kennel, rabies_tag, shelter_tag, bar_code", { count: "exact" })
    .neq("intake_type", "Clinic")
    .in("status", [...IN_SHELTER_STATUSES, ...FOSTER_STATUSES])
    .or("kennel.not.is.null,id.not.like.SB-*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  const rows = (data as FloorplanAnimal[]) || [];
  // The API caps rows per request; a short list would show occupied kennels as empty.
  if (count != null && rows.length < count) throw new Error(`Floorplan returned ${rows.length} of ${count} animals`);
  return rows;
}

const ID_CHUNK = 100;

type CountedPage = PromiseLike<{ data: unknown; error: unknown; count: number | null }>;

// The API caps rows per request. Reads every page and compares with the server's
// count, so a short list is an error rather than a result that looks complete.
async function fetchEveryRow<T>(page: (from: number, to: number) => CountedPage): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (;;) {
    const { data, error, count } = await page(out.length, out.length + PAGE - 1);
    if (error) throw error;
    if (count == null) throw new Error("Could not confirm that every record loaded");
    const rows = (data as T[]) || [];
    out.push(...rows);
    if (out.length >= count) return out;
    if (rows.length === 0) throw new Error(`Only ${out.length} of ${count} records loaded`);
  }
}

async function fetchByAnimalIds<T>(ids: string[], page: (chunk: string[], from: number, to: number) => CountedPage): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    out.push(...await fetchEveryRow<T>((from, to) => page(chunk, from, to)));
  }
  return out;
}

/** Full kennel-card data, fetched only for the animals being printed. */
export async function fetchKennelCardAnimals(ids: string[]): Promise<Animal[]> {
  return fetchByAnimalIds<Animal>(ids, (chunk, from, to) => supabase
    .from("animals")
    .select("id, name, species, breed, sex, age, weight, size, color, secondary_color, coat_type, fixed, status, sub_status, kennel, intake_date, intake_type, microchip, rabies_tag, photo_url, markings, behavior_flags, is_dangerous, is_cruelty_case, hold_type, hold_end_date, hold_adopter_info, hold_legal_info", { count: "exact" })
    .in("id", chunk).order("id").range(from, to));
}

export type RabiesRecord = Pick<MedicalRecord, "animal_id" | "type" | "description" | "next_due">;

export async function fetchRabiesRecords(animalIds: string[]): Promise<RabiesRecord[]> {
  return fetchByAnimalIds<RabiesRecord>(animalIds, (chunk, from, to) => supabase
    .from("medical_records")
    .select("animal_id, type, description, next_due", { count: "exact" })
    .eq("type", "Vaccination").ilike("description", "%rabies%")
    .in("animal_id", chunk).order("id").range(from, to));
}

export async function fetchKennelCardMedical(animalIds: string[]): Promise<MedicalRecord[]> {
  return fetchByAnimalIds<MedicalRecord>(animalIds, (chunk, from, to) => supabase
    .from("medical_records")
    .select("animal_id, type, description, date, next_due, vet, status, test_result, tested_by", { count: "exact" })
    .in("animal_id", chunk).order("date", { ascending: false }).order("id").range(from, to));
}

// ── Clinic visits ─────────────────────────────────────────────────────────────
export interface ClinicVisitRecord extends Animal {
  ownerName?: string;
  ownerPhone?: string;
  ownerPersonId?: string;
  services?: MedicalRecord[];
}

export async function fetchClinicVisits(date?: string): Promise<ClinicVisitRecord[]> {
  const targetDate = date || new Date().toISOString().split("T")[0];

  const animalsRes = await supabase
    .from("animals")
    .select("*")
    .eq("intake_type", "Clinic")
    .eq("intake_date", targetDate)
    .order("created_at", { ascending: true });
  if (animalsRes.error) throw animalsRes.error;

  const animals = (animalsRes.data as Animal[] | null) ?? [];
  if (animals.length === 0) return [];

  const allMed = (await fetchMedicalForAnimals(animals.map((a) => a.id)))
    .sort((a, b) => (a.created_at || "").localeCompare(b.created_at || ""));

  // Fetch owner links
  const animalIds = animals.map((a) => a.id);
  const { data: links } = await supabase
    .from("animal_people")
    .select("animal_id, person_id")
    .in("animal_id", animalIds);

  const personIds = [...new Set(((links as { animal_id: string; person_id: string }[] | null) ?? []).map((l) => l.person_id))];
  const { data: people } = personIds.length
    ? await supabase.from("people").select("id, first_name, last_name, phone").in("id", personIds)
    : { data: [] };

  const linkRows = (links as { animal_id: string; person_id: string }[] | null) ?? [];
  const peopleRows = (people as { id: string; first_name: string; last_name: string; phone?: string }[] | null) ?? [];

  return animals.map((animal) => {
    const link = linkRows.find((l) => l.animal_id === animal.id);
    const person = link ? peopleRows.find((p) => p.id === link.person_id) : null;
    return {
      ...animal,
      ownerName: person ? `${person.first_name} ${person.last_name}`.trim() : undefined,
      ownerPhone: person?.phone,
      ownerPersonId: person?.id,
      services: allMed.filter((m) => m.animal_id === animal.id),
    };
  });
}

export async function fetchAnimal(id: string): Promise<Animal | null> {
  const { data } = await supabase.from("animals").select("*").eq("id", id).single();
  return (data as Animal) || null;
}

async function genAnimalId(): Promise<string> {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const prefix = `${yy}-${mm}-`;
  const { data } = await supabase.from("animals").select("id").like("id", `${prefix}%`).order("id", { ascending: false }).limit(1);
  let seq = 1;
  if (data && data.length > 0) {
    const parts = (data[0] as { id: string }).id.split("-");
    const last = parseInt(parts[2] || "0", 10);
    if (!isNaN(last)) seq = last + 1;
  }
  return `${prefix}${String(seq).padStart(3, "0")}`;
}

const INTAKE_VACCINES: Record<string, Array<{ type: string; description: string; test_result?: string }>> = {
  Dog: [
    { type: "Vaccination", description: "DHPP (Distemper/Parvo)" },
    { type: "Vaccination", description: "Bordetella" },
    { type: "Treatment", description: "Strongid / Dewormer" },
    { type: "Heartworm Test", description: "Heartworm Antigen Test", test_result: "Pending" },
  ],
  Cat: [
    { type: "Vaccination", description: "FVRCP" },
    { type: "Treatment", description: "Strongid / Dewormer" },
    { type: "FIV/FeLV Combo Test", description: "FIV/FeLV Combo Test", test_result: "Pending" },
  ],
};

export async function createAnimal(animal: Partial<Animal>): Promise<Animal> {
  console.log("[intake] SUPABASE_URL:", process.env.NEXT_PUBLIC_SUPABASE_URL ? "set" : "MISSING");
  console.log("[intake] SUPABASE_ANON_KEY:", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? "set" : "MISSING");
  const id = await genAnimalId();
  // Every animal belongs to a platform customer (the shelter). Set on every insert path, all of which come through here.
  const customer = animalPlatformCustomerId(getCurrentUser());
  const tenancy = customer ? { platform_customer_id: customer } : {};
  const { data, error } = await supabase
    .from("animals")
    .insert({ ...nullifyEmptyBooleans(nullifyEmptyDates(animal, ANIMAL_DATE_FIELDS), ANIMAL_BOOL_FIELDS), id, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...demoTag(), ...tenancy })
    .select()
    .single();
  if (error) throw error;
  const created = data as Animal;

  // Auto-create intake vaccination/treatment records with status "Scheduled".
  // Staff must explicitly confirm each one as given before it shows as administered.
  const vaccines = INTAKE_VACCINES[created.species] || [];
  if (vaccines.length > 0) {
    const now = new Date();
    const dueDate = new Date(now);
    dueDate.setFullYear(dueDate.getFullYear() + 1);
    const dueDateStr = dueDate.toISOString().split("T")[0];
    const intakeDate = created.intake_date || now.toISOString().split("T")[0];
    const medResults = await Promise.all(vaccines.map((v) =>
      supabase.from("medical_records").insert({
        id: `M-${genId()}`,
        animal_id: created.id,
        animal_name: created.name,
        type: v.type,
        description: v.description,
        date: intakeDate,
        next_due: v.test_result ? undefined : dueDateStr,
        vet: "",
        status: "Scheduled",
        ...(v.test_result ? { test_result: v.test_result } : {}),
      }).select().single()
    ));
    medResults.forEach(({ data, error }, i) => {
      if (error) {
        console.error(`[createAnimal] Failed to create intake medical record "${vaccines[i]?.description}":`, error.message, error.hint || "");
      } else {
        console.log(`[createAnimal] Created ${data?.status ?? "?"} record: ${data?.description}`);
      }
    });
  }

  return created;
}

// ── Public website animals ────────────────────────────────────────────────────
export async function fetchPublicAnimals(): Promise<Animal[]> {
  const { data, error } = await supabase
    .from("animals")
    .select("id, name, species, breed, color, secondary_color, sex, age, dob, weight, fixed, status, sub_status, microchip, intake_date, photo_url, featured_photo_url, photo_urls, public_bio, show_on_website, markings")
    .eq("show_on_website", true)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data as Animal[]) || [];
}

// Public page: published animals only, and only the columns it renders.
export async function fetchPublicAnimal(id: string): Promise<Animal | null> {
  const { data, error } = await supabase
    .from("animals")
    .select("id, name, species, breed, color, secondary_color, sex, age, size, weight, fixed, status, sub_status, microchip, markings, intake_date, photo_url, photo_urls, featured_photo_url, public_bio, show_on_website")
    .eq("id", id)
    .eq("show_on_website", true)
    .maybeSingle();
  if (error) throw error;
  return (data as Animal) || null;
}

export async function uploadPublicAnimalPhoto(animalId: string, file: File): Promise<string> {
  const ext = file.name.split(".").pop() || "jpg";
  const path = `${animalId}/gallery/${Date.now()}.${ext}`;
  const { error } = await supabase.storage
    .from("animal-photos")
    .upload(path, file, { upsert: false, contentType: file.type });
  if (error) throw error;
  const { data } = supabase.storage.from("animal-photos").getPublicUrl(path);
  return data.publicUrl;
}

export async function deleteAnimal(id: string): Promise<void> {
  await supabase.from("animal_notes").delete().eq("animal_id", id);
  await supabase.from("medical_records").delete().eq("animal_id", id);
  await supabase.from("animal_people").delete().eq("animal_id", id);
  const { error } = await supabase.from("animals").delete().eq("id", id);
  if (error) throw error;
}

// A partial update: an absent/undefined field is untouched, null clears it.
// (undefined cannot clear anything — JSON drops it before it reaches Postgres.)
export type UpdateOf<T> = { [P in keyof T]?: T[P] | null };

export async function updateAnimal(id: string, updates: UpdateOf<Animal>): Promise<Animal> {
  // Strip fields that are not real DB columns (joined/virtual fields)
  const { notes: _notes, ...dbUpdates } = updates;
  void _notes;
  const cleanUpdates = nullifyEmptyBooleans(nullifyEmptyDates(dbUpdates, ANIMAL_DATE_FIELDS), ANIMAL_BOOL_FIELDS);
  console.log("[updateAnimal] payload:", JSON.stringify(cleanUpdates));
  const { data, error } = await supabase
    .from("animals")
    .update({ ...cleanUpdates, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) {
    console.error("[updateAnimal] Supabase error:", error.message, "| code:", error.code, "| details:", error.details, "| hint:", error.hint);
    throw error;
  }
  return data as Animal;
}

// ── People ───────────────────────────────────────────────────────────────────
export async function fetchPeople(): Promise<Person[]> {
  const { data } = await supabase.from("people").select("*").order("last_name");
  return (data as Person[]) || [];
}

export async function fetchPerson(id: string): Promise<Person | null> {
  const { data } = await supabase.from("people").select("*").eq("id", id).single();
  return (data as Person) || null;
}

export async function createPerson(person: Partial<Person>): Promise<Person> {
  const id = `P-${genId()}`;
  const { data, error } = await supabase
    .from("people")
    .insert({ ...nullifyEmptyDates(person, PERSON_DATE_FIELDS), id, date_added: today() })
    .select()
    .single();
  if (error) throw error;
  return data as Person;
}

export async function updatePerson(id: string, updates: UpdateOf<Person>): Promise<Person> {
  const { data, error } = await supabase
    .from("people")
    .update({ ...nullifyEmptyDates(updates, PERSON_DATE_FIELDS), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as Person;
}

// documents is a private bucket — upload/delete go through the staff-session-
// gated route (service role). What's stored in photo_id_url/photo_id_back_url
// from here on is the storage PATH, not a fetchable URL on its own; display
// code resolves it to a short-lived signed URL (see PhotoIdThumb).
export async function uploadPersonPhotoId(personId: string, file: File): Promise<string> {
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
  const path = `people/${personId}/photo-id.${ext}`;
  // Remove any existing photo-id files before uploading
  await deleteStaffFiles("documents", [
    `people/${personId}/photo-id.jpg`,
    `people/${personId}/photo-id.jpeg`,
    `people/${personId}/photo-id.png`,
    `people/${personId}/photo-id.pdf`,
  ]);
  const result = await uploadStaffFile("documents", path, file, { contentType: file.type, upsert: true });
  if (!result.ok) throw new Error(result.error);
  await updatePerson(personId, { photo_id_url: path });
  return path;
}

export async function uploadPersonPhotoIdBack(personId: string, file: File): Promise<string> {
  const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
  const path = `people/${personId}/photo-id-back.${ext}`;
  await deleteStaffFiles("documents", [
    `people/${personId}/photo-id-back.jpg`,
    `people/${personId}/photo-id-back.jpeg`,
    `people/${personId}/photo-id-back.png`,
  ]);
  const result = await uploadStaffFile("documents", path, file, { contentType: file.type, upsert: true });
  if (!result.ok) throw new Error(result.error);
  await updatePerson(personId, { photo_id_back_url: path });
  return path;
}

export async function deletePersonPhotoId(personId: string, photoUrl: string, side: "front" | "back" = "front"): Promise<void> {
  const path = extractStoragePath("documents", photoUrl);
  if (path) await deleteStaffFiles("documents", [path]);
  await updatePerson(personId, side === "back" ? { photo_id_back_url: undefined } : { photo_id_url: undefined });
}

export async function uploadPersonPhotoIdFromBlob(personId: string, blob: Blob, side: "front" | "back" = "front"): Promise<string> {
  const file = new File([blob], `photo-id-${side}-cropped.jpg`, { type: "image/jpeg" });
  if (side === "back") return uploadPersonPhotoIdBack(personId, file);
  return uploadPersonPhotoId(personId, file);
}

// ── Medical Records ──────────────────────────────────────────────────────────
export async function fetchMedical(animalId?: string): Promise<MedicalRecord[]> {
  return fetchEveryRow<MedicalRecord>((from, to) => {
    let query = supabase.from("medical_records").select("*", { count: "exact" });
    if (animalId) query = query.eq("animal_id", animalId);
    return query.order("date", { ascending: false }).order("id").range(from, to);
  });
}

export async function fetchMedicalForAnimals(animalIds: string[]): Promise<MedicalRecord[]> {
  return fetchByAnimalIds<MedicalRecord>(animalIds, (chunk, from, to) => supabase
    .from("medical_records").select("*", { count: "exact" })
    .in("animal_id", chunk).order("date", { ascending: false }).order("id").range(from, to));
}

export async function createMedical(record: Partial<MedicalRecord>): Promise<MedicalRecord> {
  const id = `M-${genId()}`;
  const { data, error } = await supabase.from("medical_records").insert({ ...record, id, created_by: getSessionUserName(), ...demoTag() }).select().single();
  if (error) throw error;
  return data as MedicalRecord;
}

export async function updateMedical(id: string, updates: Partial<MedicalRecord>): Promise<MedicalRecord> {
  console.log("[medical edit] attempting to update record:", id, updates);
  const { data, error } = await supabase
    .from("medical_records")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  console.log("[medical edit] result:", data, error);
  if (error) {
    console.error("[updateMedical] Supabase error:", error.message, "| code:", error.code, "| details:", error.details, "| hint:", error.hint);
    // If the error is a missing column (42703), fall back to updating only base columns
    if (error.code === "42703") {
      console.warn("[updateMedical] Missing column detected — falling back to base-column update. Run fix_medical_records_columns.sql in Supabase.");
      const { description, date, vet, next_due, type } = updates;
      const baseUpdate = { ...(type && { type }), ...(description !== undefined && { description }), ...(date && { date }), ...(vet !== undefined && { vet }), ...(next_due !== undefined && { next_due }) };
      const { data: fb, error: fbErr } = await supabase.from("medical_records").update(baseUpdate).eq("id", id).select().single();
      if (fbErr) throw fbErr;
      return fb as MedicalRecord;
    }
    throw error;
  }
  return data as MedicalRecord;
}

export async function deleteMedical(id: string): Promise<void> {
  const { error } = await supabase.from("medical_records").delete().eq("id", id);
  if (error) {
    console.error("[deleteMedical] Supabase error:", error.message, "| code:", error.code);
    throw error;
  }
}

// ── Dispatch Calls ───────────────────────────────────────────────────────────
export async function fetchCalls(): Promise<DispatchCall[]> {
  const { data } = await supabase
    .from("dispatch_calls")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as DispatchCall[]) || [];
}

export async function fetchCall(id: string): Promise<DispatchCall | null> {
  const { data } = await supabase.from("dispatch_calls").select("*").eq("id", id).limit(1);
  return ((data as DispatchCall[])?.[0]) || null;
}

async function genCallId(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `CALL-${year}-`;
  const { data } = await supabase
    .from("dispatch_calls")
    .select("id")
    .like("id", `${prefix}%`)
    .order("id", { ascending: false })
    .limit(1);
  let seq = 1;
  if (data && data.length > 0) {
    const raw = (data[0] as { id: string }).id.replace(prefix, "");
    const num = parseInt(raw, 10);
    if (!isNaN(num)) seq = num + 1;
  }
  return `${prefix}${String(seq).padStart(4, "0")}`;
}

export async function createCall(call: Partial<DispatchCall>): Promise<DispatchCall> {
  const id = await genCallId();
  const insertData = { ...call, id, created_by: getSessionUserName(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...demoTag() };
  console.log("[dispatch save data]", JSON.stringify(insertData, null, 2));
  const { data, error } = await supabase
    .from("dispatch_calls")
    .insert(insertData)
    .select()
    .single();
  if (error) {
    console.log("[dispatch save error]", JSON.stringify(error, null, 2));
    throw error;
  }
  console.log("[dispatch save success]", data);
  return data as DispatchCall;
}

export async function updateCall(id: string, updates: Partial<DispatchCall>): Promise<DispatchCall> {
  const updateData = { ...updates, updated_at: new Date().toISOString() };
  console.log("[dispatch save data]", JSON.stringify(updateData, null, 2));
  const { data, error } = await supabase
    .from("dispatch_calls")
    .update(updateData)
    .eq("id", id)
    .select()
    .single();
  if (error) {
    console.log("[dispatch save error]", JSON.stringify(error, null, 2));
    throw error;
  }
  console.log("[dispatch save success]", data);
  return data as DispatchCall;
}

// ── Dispatch Call ↔ Animal links ───────────────────────────────────────────────

export class DuplicateCallAnimalLinkError extends Error {
  constructor() {
    super("This animal is already linked to this call. Update the role instead?");
    this.name = "DuplicateCallAnimalLinkError";
  }
}

function narrativeTimestamp(): string {
  const now = new Date();
  return `${(now.getMonth() + 1).toString().padStart(2, "0")}/${now.getDate().toString().padStart(2, "0")}/${now.getFullYear()} ${now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`;
}

async function addCallNarrativeNote(callId: string, officer: string, text: string): Promise<void> {
  try {
    const call = await fetchCall(callId);
    if (!call) return;
    const entry = { id: genId(), time: narrativeTimestamp(), officer: officer || "Staff", text };
    const updated = [...((call.narrative || []) as import("./types").NarrativeEntry[]), entry];
    await supabase.from("dispatch_calls").update({ narrative: updated }).eq("id", callId);
  } catch (e) {
    console.error("[addCallNarrativeNote] failed:", e);
  }
}

export async function fetchAnimalsForCall(callId: string): Promise<import("./types").DispatchCallAnimal[]> {
  const { data: links } = await supabase
    .from("dispatch_call_animals")
    .select("*")
    .eq("dispatch_call_id", callId)
    .order("added_at", { ascending: false });
  const rows = (links as import("./types").DispatchCallAnimal[]) || [];
  if (rows.length === 0) return [];
  const animalIds = [...new Set(rows.map((r) => r.animal_id))];
  const { data: animalRows } = await supabase.from("animals").select("*").in("id", animalIds);
  const animalMap = new Map((animalRows as Animal[] || []).map((a) => [a.id, a]));
  return rows.map((r) => ({ ...r, animal: animalMap.get(r.animal_id) }));
}

export async function fetchCallsForAnimal(animalId: string): Promise<import("./types").DispatchCallAnimal[]> {
  const { data: links } = await supabase
    .from("dispatch_call_animals")
    .select("*")
    .eq("animal_id", animalId)
    .order("added_at", { ascending: false });
  const rows = (links as import("./types").DispatchCallAnimal[]) || [];
  if (rows.length === 0) return [];
  const callIds = [...new Set(rows.map((r) => r.dispatch_call_id))];
  const { data: callRows } = await supabase.from("dispatch_calls").select("*").in("id", callIds);
  const callMap = new Map((callRows as DispatchCall[] || []).map((c) => [c.id, c]));
  return rows
    .map((r) => ({ ...r, call: callMap.get(r.dispatch_call_id) }))
    .sort((a, b) => (b.call?.date_reported || "").localeCompare(a.call?.date_reported || ""));
}

export interface LinkAnimalToCallPayload {
  dispatch_call_id: string;
  animal_id: string;
  role?: string;
  notes?: string;
  added_by?: string;
}

// Inserts the link and appends a system narrative note to the call — used by
// the dispatch call detail modal, the bite report auto-link, and the field
// intake submission pipeline (online and offline-queue-replayed) alike, so
// every caller gets the audit trail for free instead of re-implementing it.
export async function linkAnimalToCall(payload: LinkAnimalToCallPayload): Promise<import("./types").DispatchCallAnimal> {
  const officer = payload.added_by || getSessionUserName();
  const { data, error } = await supabase
    .from("dispatch_call_animals")
    .insert({
      dispatch_call_id: payload.dispatch_call_id,
      animal_id: payload.animal_id,
      role: payload.role || "Involved",
      notes: payload.notes || undefined,
      added_by: officer,
    })
    .select()
    .single();
  if (error) {
    if (error.code === "23505") throw new DuplicateCallAnimalLinkError();
    throw error;
  }
  const animal = await fetchAnimal(payload.animal_id);
  await addCallNarrativeNote(
    payload.dispatch_call_id,
    officer,
    `Animal ${animal ? `${animal.name} (${animal.id})` : payload.animal_id} linked to call as ${payload.role || "Involved"} by ${officer} on ${narrativeTimestamp()}.`
  );
  return data as import("./types").DispatchCallAnimal;
}

export async function updateCallAnimalLink(id: string, updates: { role?: string; notes?: string }, editedBy?: string): Promise<import("./types").DispatchCallAnimal> {
  const officer = editedBy || getSessionUserName();
  const { data, error } = await supabase
    .from("dispatch_call_animals")
    .update({ ...updates, added_by: officer, added_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as import("./types").DispatchCallAnimal;
}

export async function unlinkAnimalFromCall(id: string, unlinkedBy?: string): Promise<void> {
  const { data: existing } = await supabase.from("dispatch_call_animals").select("*").eq("id", id).single();
  const link = existing as import("./types").DispatchCallAnimal | null;
  const { error } = await supabase.from("dispatch_call_animals").delete().eq("id", id);
  if (error) throw error;
  if (link) {
    const officer = unlinkedBy || getSessionUserName();
    const animal = await fetchAnimal(link.animal_id);
    await addCallNarrativeNote(
      link.dispatch_call_id,
      officer,
      `Animal ${animal ? `${animal.name} (${animal.id})` : link.animal_id} unlinked from call by ${officer} on ${narrativeTimestamp()}.`
    );
  }
}

// ── Dispatch Call ↔ People links (Suspect/Victim/Witness/Complainant/Owner) ──
// Mirrors the dispatch_call_animals pattern above: a junction table so a call
// can have any number of people per role. A row with skipped=true is a
// sentinel meaning "this role was explicitly addressed and no one applies" —
// it carries no name, just who made that call and when.

export async function fetchPeopleForCall(callId: string): Promise<import("./types").DispatchCallPerson[]> {
  const { data: links, error } = await supabase
    .from("dispatch_call_people")
    .select("*")
    .eq("dispatch_call_id", callId)
    .order("added_at", { ascending: false });
  if (error) throw error;
  const rows = (links as import("./types").DispatchCallPerson[]) || [];
  const personIds = [...new Set(rows.map((r) => r.person_id).filter(Boolean))] as string[];
  if (personIds.length === 0) return rows;
  const { data: peopleRows } = await supabase.from("people").select("*").in("id", personIds);
  const peopleMap = new Map((peopleRows as Person[] || []).map((p) => [p.id, p]));
  return rows.map((r) => ({ ...r, person: r.person_id ? peopleMap.get(r.person_id) : undefined }));
}

export async function fetchCallsForPerson(personId: string): Promise<import("./types").DispatchCallPerson[]> {
  const { data: links } = await supabase
    .from("dispatch_call_people")
    .select("*")
    .eq("person_id", personId)
    .order("added_at", { ascending: false });
  const rows = (links as import("./types").DispatchCallPerson[]) || [];
  if (rows.length === 0) return [];
  const callIds = [...new Set(rows.map((r) => r.dispatch_call_id))];
  const { data: callRows } = await supabase.from("dispatch_calls").select("*").in("id", callIds);
  const callMap = new Map((callRows as DispatchCall[] || []).map((c) => [c.id, c]));
  return rows
    .map((r) => ({ ...r, call: callMap.get(r.dispatch_call_id) }))
    .sort((a, b) => (b.call?.date_reported || "").localeCompare(a.call?.date_reported || ""));
}

// Soft duplicate check (not a DB constraint — a person can legitimately show
// up more than once on a call, e.g. a witness who's also the complainant, so
// this only warns, it never blocks): matches on phone, or on name+address.
export function findDuplicateCallPerson(
  existing: import("./types").DispatchCallPerson[],
  candidate: { first_name?: string; last_name?: string; phone?: string; address?: string }
): import("./types").DispatchCallPerson | undefined {
  const normPhone = (candidate.phone || "").replace(/\D/g, "");
  const name = [candidate.first_name, candidate.last_name].map((s) => (s || "").trim()).filter(Boolean).join(" ").toLowerCase();
  const normAddress = (candidate.address || "").trim().toLowerCase();
  return existing.find((e) => {
    if (e.skipped) return false;
    if (normPhone && (e.phone || "").replace(/\D/g, "") === normPhone) return true;
    if (name && normAddress) {
      const eName = [e.first_name, e.last_name].filter(Boolean).join(" ").trim().toLowerCase();
      if (eName === name && (e.address || "").trim().toLowerCase() === normAddress) return true;
    }
    return false;
  });
}

export interface LinkPersonToCallPayload {
  dispatch_call_id: string;
  person_id?: string | null;
  role: string;
  first_name?: string;
  last_name?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  dob?: string;
  drivers_license?: string;
  physical_description?: string;
  notes?: string;
  skipped?: boolean;
  added_by?: string;
}

export async function linkPersonToCall(payload: LinkPersonToCallPayload): Promise<import("./types").DispatchCallPerson> {
  const officer = payload.added_by || getSessionUserName();
  const clean = nullifyEmptyBooleans(nullifyEmptyDates({ ...payload, added_by: officer }, DISPATCH_CALL_PERSON_DATE_FIELDS), DISPATCH_CALL_PERSON_BOOL_FIELDS);
  const { data, error } = await supabase
    .from("dispatch_call_people")
    .insert(clean)
    .select()
    .single();
  if (error) throw error;
  const name = [payload.first_name, payload.last_name].filter(Boolean).join(" ");
  await addCallNarrativeNote(
    payload.dispatch_call_id,
    officer,
    payload.skipped
      ? `No ${payload.role.toLowerCase()} identified — skipped by ${officer} on ${narrativeTimestamp()}.`
      : `${payload.role} added to call: ${name || "Unnamed person"} by ${officer} on ${narrativeTimestamp()}.`
  );
  return data as import("./types").DispatchCallPerson;
}

export async function updateCallPersonLink(id: string, updates: UpdateOf<LinkPersonToCallPayload>, editedBy?: string): Promise<import("./types").DispatchCallPerson> {
  const officer = editedBy || getSessionUserName();
  const clean = nullifyEmptyBooleans(nullifyEmptyDates(updates, DISPATCH_CALL_PERSON_DATE_FIELDS), DISPATCH_CALL_PERSON_BOOL_FIELDS);
  const { data, error } = await supabase
    .from("dispatch_call_people")
    .update({ ...clean, added_by: officer, added_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as import("./types").DispatchCallPerson;
}

export async function removeCallPerson(id: string, removedBy?: string): Promise<void> {
  const { data: existing } = await supabase.from("dispatch_call_people").select("*").eq("id", id).single();
  const row = existing as import("./types").DispatchCallPerson | null;
  const { error } = await supabase.from("dispatch_call_people").delete().eq("id", id);
  if (error) throw error;
  if (row) {
    const officer = removedBy || getSessionUserName();
    const name = [row.first_name, row.last_name].filter(Boolean).join(" ") || row.role;
    await addCallNarrativeNote(row.dispatch_call_id, officer, `${row.role} removed from call: ${name} by ${officer} on ${narrativeTimestamp()}.`);
  }
}

// ── Scene Animals (informational-only, no animals record) ────────────────────
// Stored inline as dispatch_calls.scene_animals JSONB — no date/boolean
// columns on an entry (count is an integer, added_at is DB/client-stamped,
// never user-edited), so there's nothing for nullifyEmptyDates/Booleans to
// sanitize on this payload.
export interface SceneAnimalPayload {
  species: string;
  breed?: string;
  count?: number;
  color?: string;
  sex?: string;
  owner?: string;
  temperament?: string;
  notes?: string;
  added_by?: string;
}

export async function addSceneAnimalToCall(callId: string, payload: SceneAnimalPayload): Promise<DispatchCall> {
  const call = await fetchCall(callId);
  if (!call) throw new Error("Call not found");
  const officer = payload.added_by || getSessionUserName();
  const entry: import("./types").SceneAnimal = {
    id: genId(),
    species: payload.species,
    breed: payload.breed || undefined,
    count: payload.count ?? 1,
    color: payload.color || undefined,
    sex: payload.sex || undefined,
    owner: payload.owner || undefined,
    temperament: payload.temperament || undefined,
    notes: payload.notes || undefined,
    added_by: officer,
    added_at: new Date().toISOString(),
  };
  const updated = [...((call.scene_animals || []) as import("./types").SceneAnimal[]), entry];
  const saved = await updateCall(callId, { scene_animals: updated });
  await addCallNarrativeNote(
    callId,
    officer,
    `Scene animal noted (informational only): ${entry.count} ${entry.species}${entry.breed ? ` (${entry.breed})` : ""} by ${officer} on ${narrativeTimestamp()}.`
  );
  return saved;
}

export async function updateSceneAnimalOnCall(callId: string, sceneAnimalId: string, updates: Partial<SceneAnimalPayload>): Promise<DispatchCall> {
  const call = await fetchCall(callId);
  if (!call) throw new Error("Call not found");
  const list = ((call.scene_animals || []) as import("./types").SceneAnimal[]).map((s) =>
    s.id === sceneAnimalId ? { ...s, ...updates } : s
  );
  return updateCall(callId, { scene_animals: list });
}

export async function removeSceneAnimalFromCall(callId: string, sceneAnimalId: string): Promise<DispatchCall> {
  const call = await fetchCall(callId);
  if (!call) throw new Error("Call not found");
  const list = ((call.scene_animals || []) as import("./types").SceneAnimal[]).filter((s) => s.id !== sceneAnimalId);
  return updateCall(callId, { scene_animals: list });
}

// ── Prior Scene Info (address history) ────────────────────────────────────────
export interface PriorSceneCall {
  call: DispatchCall;
  sceneAnimals: import("./types").SceneAnimal[];
  animalLinks: import("./types").DispatchCallAnimal[];
  citations: import("./types").Citation[];
}

// Every past call at the same street address (normalized exact match, same
// convention as fetchAddressIncidentCount above) that has any animal
// information on file — scene_animals, a dispatch_call_animals link, or a
// citation naming either — newest first. Lets an officer see what's likely
// on scene, and what's already been cited there, before they arrive.
export async function fetchPriorSceneInfo(address: string, excludeCallId?: string): Promise<PriorSceneCall[]> {
  const norm = address.trim().toLowerCase();
  if (!norm) return [];
  const { data } = await supabase.from("dispatch_calls").select("*");
  const calls = ((data as DispatchCall[]) || [])
    .filter((c) => c.id !== excludeCallId && (c.address || "").trim().toLowerCase() === norm)
    .sort((a, b) => (b.date_reported || "").localeCompare(a.date_reported || ""));
  if (calls.length === 0) return [];

  const callIds = calls.map((c) => c.id);
  const [{ data: linkRows }, { data: citRows }] = await Promise.all([
    supabase.from("dispatch_call_animals").select("*").in("dispatch_call_id", callIds),
    supabase.from("citations").select("*").in("call_id", callIds),
  ]);
  const links = (linkRows as import("./types").DispatchCallAnimal[]) || [];
  const citations = ((citRows as import("./types").Citation[]) || []).filter((c) => c.linked_animal_id || c.linked_scene_animal_id);
  const animalIds = [...new Set(links.map((l) => l.animal_id))];
  const { data: animalRows } = animalIds.length > 0
    ? await supabase.from("animals").select("*").in("id", animalIds)
    : { data: [] as Animal[] };
  const animalMap = new Map((animalRows as Animal[] || []).map((a) => [a.id, a]));

  return calls
    .map((call) => ({
      call,
      sceneAnimals: (call.scene_animals || []) as import("./types").SceneAnimal[],
      animalLinks: links.filter((l) => l.dispatch_call_id === call.id).map((l) => ({ ...l, animal: animalMap.get(l.animal_id) })),
      citations: citations.filter((c) => c.call_id === call.id),
    }))
    .filter((entry) => entry.sceneAnimals.length > 0 || entry.animalLinks.length > 0 || entry.citations.length > 0);
}

// ── Pending Follow-Up ─────────────────────────────────────────────────────────
const DISPATCH_CALL_DATE_FIELDS = ["follow_up_due_date"] as const;

export interface FollowUpInput {
  reason: string;
  dueDate: string;
  assignedOfficer?: string;
  notes?: string;
  movedBy: string;
}

export async function moveCallToPendingFollowUp(call: DispatchCall, input: FollowUpInput): Promise<DispatchCall> {
  const entry: NarrativeEntry = {
    id: genId(), time: nowTime(), officer: "System",
    text: `Call moved to Pending Follow-Up by ${input.movedBy} on ${today()}. Reason: ${input.reason}. Due: ${input.dueDate}.`,
  };
  const narrative = [...((call.narrative || []) as NarrativeEntry[]), entry];
  const payload = nullifyEmptyDates({
    status: "Pending Follow-Up",
    follow_up_required: true,
    follow_up_reason: input.reason,
    follow_up_due_date: input.dueDate,
    follow_up_assigned_officer: input.assignedOfficer || undefined,
    follow_up_moved_by: input.movedBy,
    follow_up_moved_at: new Date().toISOString(),
    follow_up_notes: input.notes || undefined,
    narrative,
  }, DISPATCH_CALL_DATE_FIELDS);
  return updateCall(call.id, payload);
}

export async function extendFollowUp(call: DispatchCall, input: FollowUpInput): Promise<DispatchCall> {
  const entry: NarrativeEntry = {
    id: genId(), time: nowTime(), officer: "System",
    text: `Follow-up extended by ${input.movedBy} on ${today()}. New due date: ${input.dueDate}. Reason: ${input.reason}.`,
  };
  const narrative = [...((call.narrative || []) as NarrativeEntry[]), entry];
  const payload = nullifyEmptyDates({
    follow_up_reason: input.reason,
    follow_up_due_date: input.dueDate,
    follow_up_assigned_officer: input.assignedOfficer || undefined,
    follow_up_notes: input.notes || undefined,
    narrative,
  }, DISPATCH_CALL_DATE_FIELDS);
  return updateCall(call.id, payload);
}

export async function reopenFollowUp(call: DispatchCall, reopenedBy: string, newStatus = "Dispatched"): Promise<DispatchCall> {
  const entry: NarrativeEntry = {
    id: genId(), time: nowTime(), officer: "System",
    text: `Call reopened from Pending Follow-Up by ${reopenedBy} on ${today()}. Status set to ${newStatus}.`,
  };
  const narrative = [...((call.narrative || []) as NarrativeEntry[]), entry];
  return updateCall(call.id, { status: newStatus, follow_up_required: false, narrative });
}

export async function closeFollowUp(call: DispatchCall, closedBy: string, disposition: string): Promise<DispatchCall> {
  const entry: NarrativeEntry = {
    id: genId(), time: nowTime(), officer: "System",
    text: `Case closed from Pending Follow-Up by ${closedBy} on ${today()}.${disposition ? ` Disposition: ${disposition}` : ""}`,
  };
  const narrative = [...((call.narrative || []) as NarrativeEntry[]), entry];
  const response_notes = [call.response_notes, disposition ? `Disposition: ${disposition}` : ""].filter(Boolean).join("\n");
  return updateCall(call.id, { status: "Resolved", follow_up_required: false, narrative, response_notes: response_notes || undefined });
}

export async function fetchPendingFollowUpCalls(): Promise<DispatchCall[]> {
  const { data } = await supabase
    .from("dispatch_calls")
    .select("*")
    .eq("status", "Pending Follow-Up")
    .order("follow_up_due_date", { ascending: true });
  return (data as DispatchCall[]) || [];
}

// ── Citations ─────────────────────────────────────────────────────────────────
export async function fetchCitations(): Promise<Citation[]> {
  const { data } = await supabase
    .from("citations")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as Citation[]) || [];
}

export async function createCitation(cit: Partial<Citation>): Promise<Citation> {
  const { data, error } = await supabase.from("citations").insert({ ...nullifyEmptyDates(cit, CITATION_DATE_FIELDS), ...demoTag() }).select().single();
  if (error) throw error;
  return data as Citation;
}

// documents is private — returns the storage path (see PhotoIdThumb for display).
export async function uploadCitationPhotoId(citationNumber: string, file: File): Promise<string> {
  const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
  const path = `citations/${citationNumber}/photo-id.${ext}`;
  const exts = ["jpg", "jpeg", "png", "webp", "pdf"];
  await deleteStaffFiles("documents", exts.map((e) => `citations/${citationNumber}/photo-id.${e}`));
  const result = await uploadStaffFile("documents", path, file, { contentType: file.type, upsert: true });
  if (!result.ok) throw new Error(result.error);
  return path;
}

export async function updateCitationDisposition(
  citation: Citation,
  entry: DispositionEntry,
  createFineReceipt: boolean,
): Promise<Citation> {
  const history: DispositionEntry[] = Array.isArray(citation.disposition_history)
    ? [...citation.disposition_history, entry]
    : [entry];

  const updates: Partial<Citation> = {
    status: entry.status,
    disposition_history: history,
  };
  if (entry.judgeName)              updates.judge_name = entry.judgeName;
  if (entry.dismissedReason)        updates.dismissed_reason = entry.dismissedReason;
  if (entry.fineAmount !== undefined && entry.fineAmount > 0)
                                    updates.fine_amount = entry.fineAmount;
  if (entry.amountPaid !== undefined && entry.amountPaid > 0)
                                    updates.fine_paid = String(entry.amountPaid);
  if (entry.paymentMethod)          updates.payment_method_used = entry.paymentMethod;
  if (entry.communityServiceHours)  updates.community_service_hours = entry.communityServiceHours;
  if (entry.newCourtDate)           updates.court_date = entry.newCourtDate;

  const { data, error } = await supabase.from("citations").update(updates).eq("id", citation.id).select().single();
  if (error) throw error;

  if (createFineReceipt && entry.amountPaid && entry.amountPaid > 0) {
    const violatorName = citation.violator_last
      ? [citation.violator_last, citation.violator_first].filter(Boolean).join(", ")
      : (citation.violator_name || "Unknown");
    await createReceipt({
      date: entry.date,
      category: "Services",
      line_items: [{ item: `Citation Fine — #${citation.citation_number}`, qty: 1, price: entry.amountPaid }],
      total: entry.amountPaid,
      payment_method: entry.paymentMethod || "Cash",
      anonymous: false,
      person_name: violatorName,
      notes: `Citation fine payment. Citation #${citation.citation_number}. ${entry.notes || ""}`.trim(),
    });
  }

  return data as Citation;
}

export async function updateCitation(id: string, updates: Partial<Citation>): Promise<Citation> {
  const { data, error } = await supabase.from("citations").update(nullifyEmptyDates(updates, CITATION_DATE_FIELDS)).eq("id", id).select().single();
  if (error) throw error;
  return data as Citation;
}

// ── Receipts ──────────────────────────────────────────────────────────────────
export async function fetchReceipts(): Promise<Receipt[]> {
  const { data } = await supabase
    .from("receipts")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as Receipt[]) || [];
}

export async function createReceipt(receipt: Partial<Receipt>): Promise<Receipt> {
  const id = genReceiptId();
  const { data, error } = await supabase.from("receipts").insert({ ...receipt, id, created_by: getSessionUserName() }).select().single();
  if (error) throw error;
  return data as Receipt;
}

export async function fetchReceiptsByAnimal(animalId: string): Promise<Receipt[]> {
  const { data } = await supabase
    .from("receipts")
    .select("*")
    .eq("animal_id", animalId)
    .order("created_at", { ascending: false });
  return (data as Receipt[]) || [];
}

// ── Adoptions ─────────────────────────────────────────────────────────────────
export async function fetchAdoptions(): Promise<AdoptionRecord[]> {
  const { data } = await supabase
    .from("adoption_records")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as AdoptionRecord[]) || [];
}

export async function fetchAdoptionsByAnimal(animalId: string): Promise<AdoptionRecord[]> {
  const { data } = await supabase
    .from("adoption_records")
    .select("*")
    .eq("animal_id", animalId)
    .order("created_at", { ascending: false });
  return (data as AdoptionRecord[]) || [];
}

const ADOPTION_DATE_FIELDS = ["adoption_date"] as const;

export async function createAdoption(record: Partial<AdoptionRecord>): Promise<AdoptionRecord> {
  if (!record.adopter_id) {
    throw new Error("An adopter must be attached to complete this adoption.");
  }
  const id = `ADO-${genId()}`;
  const { data, error } = await supabase
    .from("adoption_records")
    .insert({ ...nullifyEmptyDates(record, ADOPTION_DATE_FIELDS), id })
    .select()
    .single();
  if (error) throw error;
  return data as AdoptionRecord;
}

// ── Staff Scope ──────────────────────────────────────────────────────────────
// The single source of truth for "which staff_accounts rows belong to this
// customer." Every officer/staff list on the shelter or clinic side must
// route through one of these two — never query staff_accounts directly for
// a list of people — so a clinic account (or a different shelter, once
// there's more than one) can never leak into another customer's staff
// pickers again. customerId defaults to the current session's own
// platform_customer_id when omitted. Pass activeOnly: false for a staff
// MANAGEMENT list (admin/team pages) that also needs to show and re-enable
// disabled accounts — every assignable-officer/dropdown use should leave it
// at the default (true).
export async function getShelterStaff(customerId?: string, opts?: { activeOnly?: boolean }): Promise<StaffAccount[]> {
  const scopeId = customerId ?? getCurrentUser()?.platform_customer_id;
  const activeOnly = opts?.activeOnly ?? true;
  let q = supabase.from("staff_accounts").select("id, username, first_name, last_name, role, badge, phone, email, active, permissions, is_super_admin, account_type, platform_customer_id, current_field_status, last_location_lat, last_location_lng, last_status_update, tracking_active").eq("account_type", "shelter");
  if (activeOnly) q = q.eq("active", true);
  if (scopeId) {
    // Rows that predate the platform_customer_id backfill are treated as
    // belonging to the (today, only) shelter customer rather than excluded.
    q = q.or(`platform_customer_id.is.null,platform_customer_id.eq.${scopeId}`);
  }
  const { data, error } = await q.order("last_name").order("first_name");
  if (error) { console.error("[getShelterStaff]", error.message); return []; }
  return (data as StaffAccount[]) || [];
}

export async function getClinicStaff(customerId?: string, opts?: { activeOnly?: boolean }): Promise<StaffAccount[]> {
  const scopeId = customerId ?? getCurrentUser()?.platform_customer_id;
  if (!scopeId) return [];
  const activeOnly = opts?.activeOnly ?? true;
  let q = supabase.from("staff_accounts").select("*").eq("account_type", "clinic").eq("platform_customer_id", scopeId);
  if (activeOnly) q = q.eq("active", true);
  const { data, error } = await q
    .order("first_name")
    .order("last_name");
  if (error) { console.error("[getClinicStaff]", error.message); return []; }
  return (data as StaffAccount[]) || [];
}

// ── Officers ──────────────────────────────────────────────────────────────────
export async function fetchOfficers(): Promise<Officer[]> {
  const [officersRes, staffRows] = await Promise.all([
    supabase.from("officers").select("*").order("name"),
    getShelterStaff(),
  ]);

  const officerRows = (officersRes.data as Officer[]) || [];

  // Map active staff into Officer shape — exclude Volunteers
  const staffOfficers: Officer[] = staffRows
    .filter((s) => !hasRole(s, "Volunteer"))
    .map((s) => ({
      id: `staff-${s.id}`,
      name: `${s.first_name || ""} ${s.last_name || ""}`.trim(),
      badge: s.badge || "",
      status: "Available",
      vehicle: "",
      zone: "",
      phone: s.phone || "",
      shift: "",
    }));

  // Merge: officers table takes precedence; skip staff entries that already have an officers row (by badge match)
  const officerBadges = new Set(officerRows.map((o) => o.badge).filter(Boolean));
  const staffOfficersFiltered = staffOfficers.filter(
    (s) => !s.badge || !officerBadges.has(s.badge)
  );

  return [...officerRows, ...staffOfficersFiltered];
}

// ── Animal Notes ──────────────────────────────────────────────────────────────
function getSessionUserName(): string {
  try {
    const raw = typeof window !== "undefined" ? sessionStorage.getItem(CURRENT_USER_KEY) : null;
    if (!raw) return "Staff";
    const u = JSON.parse(raw) as { firstName?: string; first_name?: string; lastName?: string; last_name?: string; username?: string };
    return `${u.firstName || u.first_name || ""} ${u.lastName || u.last_name || ""}`.trim() || u.username || "Staff";
  } catch { return "Staff"; }
}

function newNoteRow(table: "animal_notes" | "people_notes", recordId: string, text: string, type: string, popup: boolean): NoteRow {
  const now = new Date();
  return {
    id: `${table === "people_notes" ? "PN" : "N"}-${genId()}${genId()}`,
    ...(table === "people_notes" ? { person_id: recordId } : { animal_id: recordId }),
    text,
    type,
    popup,
    created_by: getSessionUserName(),
    date: now.toISOString().split("T")[0],
    time: now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }),
  };
}

// Throws unless the note is in the database. A duplicate id means an earlier
// attempt landed and only its response was lost, so it counts as saved.
export async function saveNoteRow(row: NoteRow): Promise<void> {
  const { error } = await supabase.from(row.person_id ? "people_notes" : "animal_notes").insert(row);
  if (error && error.code !== "23505") throw error;
}

async function saveNoteRowOrKeep(row: NoteRow): Promise<void> {
  try {
    await saveNoteRow(row);
  } catch (e) {
    console.error("[note] not saved:", e);
    keepUnsavedNote(row, errorMessage(e));
  }
}

// For a note that is the whole action: the caller must show the error.
export async function addAnimalNote(animalId: string, text: string, type: string, popup = false): Promise<NoteRow> {
  const row = newNoteRow("animal_notes", animalId, text, type, popup);
  await saveNoteRow(row);
  return row;
}

// For a note attached to a larger workflow. Never throws: failing there would
// make staff (or the offline queue) repeat the workflow and duplicate the
// record. A failed note goes to the unsaved-notes banner instead.
export async function addAnimalNoteOrKeep(animalId: string, text: string, type: string, popup = false): Promise<void> {
  await saveNoteRowOrKeep(newNoteRow("animal_notes", animalId, text, type, popup));
}

export async function fetchAnimalNotes(animalId: string) {
  const { data, error } = await supabase
    .from("animal_notes")
    .select("*")
    .eq("animal_id", animalId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function toggleAnimalNotePopup(noteId: string, popup: boolean): Promise<void> {
  const { error } = await supabase.from("animal_notes").update({ popup }).eq("id", noteId).select("id").single();
  if (error) throw error;
}

// ── People Notes ──────────────────────────────────────────────────────────────
// Same contract as addAnimalNote / addAnimalNoteOrKeep. Popup person notes are
// what officers are warned by, so none of this may fail silently.
export async function addPersonNote(personId: string, text: string, type: string, popup = false): Promise<NoteRow> {
  const row = newNoteRow("people_notes", personId, text, type, popup);
  await saveNoteRow(row);
  return row;
}

export async function addPersonNoteOrKeep(personId: string, text: string, type: string, popup = false): Promise<void> {
  await saveNoteRowOrKeep(newNoteRow("people_notes", personId, text, type, popup));
}

export async function fetchPersonNotes(personId: string) {
  const { data, error } = await supabase
    .from("people_notes")
    .select("*")
    .eq("person_id", personId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function togglePersonNotePopup(noteId: string, popup: boolean): Promise<void> {
  const { error } = await supabase.from("people_notes").update({ popup }).eq("id", noteId).select("id").single();
  if (error) throw error;
}

// ── Dispatch Danger Alerts ────────────────────────────────────────────────────
// Officer-safety check: surfaces popup-flagged people_notes for a linked/matched
// person, plus other flagged people and prior citation/bite/cruelty history at
// a given address. Reuses the existing popup-notes flagging system on people —
// no separate danger flag exists.

export function findPeopleAtAddress(people: Person[], address: string): Person[] {
  const norm = address.trim().toLowerCase();
  if (!norm) return [];
  return people.filter((p) => (p.address || "").trim().toLowerCase() === norm);
}

export function findPersonMatch(people: Person[], opts: { personId?: string | null; first?: string; last?: string; phone?: string; address?: string }): Person | undefined {
  if (opts.personId) return people.find((p) => p.id === opts.personId);
  const name = [opts.first, opts.last].map((s) => (s || "").trim()).filter(Boolean).join(" ").toLowerCase();
  if (!name) return undefined;
  const normPhone = (opts.phone || "").replace(/\D/g, "");
  const normAddress = (opts.address || "").trim().toLowerCase();
  return people.find((p) => {
    const pName = `${p.first_name} ${p.last_name}`.trim().toLowerCase();
    if (pName !== name) return false;
    if (normPhone && (p.phone || "").replace(/\D/g, "") === normPhone) return true;
    if (normAddress && (p.address || "").trim().toLowerCase() === normAddress) return true;
    return false;
  });
}

export async function fetchPopupNotesForPeople(personIds: string[]): Promise<PersonNote[]> {
  const ids = [...new Set(personIds)].filter(Boolean);
  if (ids.length === 0) return [];
  const { data, error } = await supabase.from("people_notes").select("*").in("person_id", ids).eq("popup", true);
  if (error) throw error;
  return (data as PersonNote[]) || [];
}

// Prior dispatch calls at the same address that involved a citation, or whose
// call type indicates a bite or cruelty incident.
export async function fetchAddressIncidentCount(address: string, excludeCallId?: string): Promise<number> {
  const norm = address.trim().toLowerCase();
  if (!norm) return 0;
  const { data, error } = await supabase.from("dispatch_calls").select("id, address, type");
  if (error) throw error;
  const calls = ((data as Array<{ id: string; address?: string; type?: string }>) || [])
    .filter((c) => c.id !== excludeCallId && (c.address || "").trim().toLowerCase() === norm);
  if (calls.length === 0) return 0;
  const ids = calls.map((c) => c.id);
  const { data: cits, error: citErr } = await supabase.from("citations").select("call_id").in("call_id", ids);
  if (citErr) throw citErr;
  const citedCallIds = new Set(((cits as Array<{ call_id?: string }>) || []).map((c) => c.call_id).filter(Boolean));
  return calls.filter((c) => citedCallIds.has(c.id) || /bite|cruelt/i.test(c.type || "")).length;
}

// ── Animal Documents ──────────────────────────────────────────────────────────
export interface AnimalDocument {
  id: string;
  animal_id: string;
  animal_name?: string;
  file_name: string;
  file_url: string;
  file_type?: string;
  file_size?: number;
  category?: string;
  notes?: string;
  uploaded_by?: string;
  created_at?: string;
}

export async function fetchAnimalDocuments(animalId: string): Promise<AnimalDocument[]> {
  const { data } = await supabase.from("animal_documents").select("*").eq("animal_id", animalId).order("created_at", { ascending: false });
  return (data as AnimalDocument[]) || [];
}

// documents is private — file_url stores the storage path from here on.
export async function uploadAnimalDocument(
  animalId: string,
  animalName: string,
  file: File,
  category: string,
  notes: string,
  uploadedBy: string,
): Promise<AnimalDocument> {
  const path = `${animalId}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const result = await uploadStaffFile("documents", path, file, { upsert: false });
  if (!result.ok) throw new Error(result.error);
  const { data, error } = await supabase.from("animal_documents").insert({
    animal_id: animalId,
    animal_name: animalName,
    file_name: file.name,
    file_url: path,
    file_type: file.type,
    file_size: file.size,
    category,
    notes,
    uploaded_by: uploadedBy,
  }).select().single();
  if (error) throw error;
  return data as AnimalDocument;
}

export async function deleteAnimalDocument(doc: AnimalDocument): Promise<void> {
  const path = extractStoragePath("documents", doc.file_url);
  if (path) await deleteStaffFiles("documents", [path]);
  await supabase.from("animal_documents").delete().eq("id", doc.id);
}

// ── Staff Options ──────────────────────────────────────────────────────────────
// Returns a sorted "First Last" list for vet/staff dropdowns (StaffSelect),
// scoped to the current logged-in user's own portal — shelter staff for a
// shelter session, clinic staff for a clinic session — active accounts that
// are not Volunteers.
export async function fetchStaffOptions(): Promise<string[]> {
  try {
    const cu = getCurrentUser();
    const rows = cu?.account_type === "clinic" ? await getClinicStaff() : await getShelterStaff();
    return rows
      .filter((p) => !hasRole(p, "Volunteer"))
      .map((p) => [p.first_name, p.last_name].filter(Boolean).join(" ").trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

// ── Shelter Config ─────────────────────────────────────────────────────────────

// Extract a flat ordered list of kennel label strings from raw shelter config data.
// Safe to call with null / unknown input.
export function kennelLabelsFromConfig(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const labels: string[] = [];
  for (const room of raw) {
    if (room && typeof room === "object" && (room as Record<string, unknown>).type === "kennels") {
      const roomLabels = (room as Record<string, unknown>).labels;
      if (Array.isArray(roomLabels)) labels.push(...roomLabels as string[]);
    }
  }
  return labels;
}

export async function fetchShelterConfig() {
  const { data } = await supabase.from("shelter_config").select("config_data").eq("id", 1).single();
  const raw = data?.config_data;
  if (!raw) return null;
  // Stored as flat array (designer saves it this way)
  if (Array.isArray(raw)) return raw;
  // Seeded as { rooms: [...] } object
  if (raw.rooms && Array.isArray(raw.rooms)) return raw.rooms;
  return null;
}

export async function saveShelterConfig(config: object): Promise<void> {
  await supabase.from("shelter_config").upsert({ id: 1, config_data: config, updated_at: new Date().toISOString() });
}

export async function updateStaffTheme(userId: string, theme: "light" | "dark"): Promise<void> {
  await supabase.from("staff_accounts").update({ theme_preference: theme }).eq("id", userId);
}

// ── Shelter Settings (stored in shelter_config id=3) ─────────────────────────
export async function fetchShelterSettings(): Promise<import("./types").ShelterSettings> {
  const defaults: import("./types").ShelterSettings = {
    shelter_name: "Morgan County Animal Services",
    shelter_address: "2392 Athens Hwy, Madison, GA 30650",
    shelter_phone: "706.752.1195",
    gda_license_number: "",
  };
  try {
    const { data } = await supabase.from("shelter_config").select("config_data").eq("id", 3).maybeSingle();
    if (!data?.config_data) return defaults;
    return { ...defaults, ...(data.config_data as object) };
  } catch { return defaults; }
}

export async function saveShelterSettings(settings: import("./types").ShelterSettings): Promise<void> {
  await supabase.from("shelter_config").upsert({ id: 3, config_data: settings as unknown as Record<string, unknown>, updated_at: new Date().toISOString() });
}

// ── Court Settings (stored in shelter_config id=2) ────────────────────────────
export async function fetchCourtSettings(): Promise<import("./types").CourtSettings> {
  const defaults = { magistrate_email: "", municipal_email: "", portal_url: "https://sheltertrace.com/court" };
  try {
    const { data } = await supabase.from("shelter_config").select("config_data").eq("id", 2).maybeSingle();
    if (!data?.config_data) return defaults;
    return { ...defaults, ...(data.config_data as object) };
  } catch { return defaults; }
}

export async function saveCourtSettings(settings: import("./types").CourtSettings): Promise<void> {
  await supabase.from("shelter_config").upsert({ id: 2, config_data: settings as unknown as Record<string, unknown>, updated_at: new Date().toISOString() });
}

export async function markCitationNotified(id: string): Promise<void> {
  await supabase.from("citations").update({ court_notified: true, court_notified_at: new Date().toISOString() }).eq("id", id);
}

export async function markCitationEmailSent(id: string): Promise<void> {
  await supabase.from("citations").update({ email_sent: true, email_sent_at: new Date().toISOString() }).eq("id", id);
}

// ── Forms ─────────────────────────────────────────────────────────────────────
export async function fetchForms(formType?: import("./types").FormType): Promise<import("./types").ShelterForm[]> {
  let q = supabase.from("forms").select("*").order("created_at", { ascending: false });
  if (formType) q = q.eq("form_type", formType);
  const { data } = await q;
  return (data as import("./types").ShelterForm[]) || [];
}

export async function createForm(form: Omit<import("./types").ShelterForm, "id" | "created_at">): Promise<import("./types").ShelterForm> {
  const { data, error } = await supabase.from("forms").insert(form).select().single();
  if (error) throw error;
  return data as import("./types").ShelterForm;
}

export async function fetchAdoptionsByPerson(personId: string): Promise<import("./types").AdoptionRecord[]> {
  const { data } = await supabase.from("adoption_records").select("*")
    .eq("adopter_id", personId).order("adoption_date", { ascending: false });
  return (data as import("./types").AdoptionRecord[]) || [];
}

export async function fetchReceiptsByPerson(personId: string): Promise<import("./types").Receipt[]> {
  const { data } = await supabase.from("receipts").select("*")
    .eq("person_id", personId).order("date", { ascending: false });
  return (data as import("./types").Receipt[]) || [];
}

export async function fetchCallsByPerson(personId: string, personName?: string): Promise<import("./types").DispatchCall[]> {
  const { data } = await supabase.from("dispatch_calls").select("*").order("created_at", { ascending: false });
  const calls = (data as import("./types").DispatchCall[]) || [];
  const nameLower = personName?.toLowerCase();
  return calls.filter((c) => {
    const parties = c.involved_parties || [];
    return parties.some((p) =>
      (personId && p.id === personId) ||
      (nameLower && p.name?.toLowerCase() === nameLower)
    );
  });
}

export async function fetchCitationsByPerson(firstName?: string, lastName?: string): Promise<import("./types").Citation[]> {
  const { data } = await supabase.from("citations").select("*").order("date", { ascending: false });
  const all = (data as import("./types").Citation[]) || [];
  if (!firstName && !lastName) return [];
  const fullName = [firstName, lastName].filter(Boolean).join(" ").toLowerCase();
  return all.filter((c) => {
    const citFirst = c.violator_first || "";
    const citLast = c.violator_last || "";
    const citFull = c.violator_name || [citFirst, citLast].filter(Boolean).join(" ");
    return citFull.toLowerCase() === fullName;
  });
}

export async function fetchCitationsForAnimal(animalId: string): Promise<import("./types").Citation[]> {
  const { data } = await supabase.from("citations").select("*").eq("linked_animal_id", animalId).order("date", { ascending: false });
  return (data as import("./types").Citation[]) || [];
}

// ── Rescue Groups ─────────────────────────────────────────────────────────────
export async function fetchRescueGroups(): Promise<import("./types").RescueGroup[]> {
  const { data } = await supabase.from("rescue_groups").select("*").order("organization_name");
  return (data as import("./types").RescueGroup[]) || [];
}

export async function createRescueGroup(group: Omit<import("./types").RescueGroup, "id" | "created_at" | "updated_at">): Promise<import("./types").RescueGroup> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(group)) {
    if (k === "id" || k === "created_at" || k === "updated_at") continue;
    clean[k] = typeof v === "string" && v.trim() === "" ? null : v;
  }
  if (!clean.organization_name) throw new Error("Organization name is required");
  const { data, error } = await supabase.from("rescue_groups").insert(clean).select().single();
  if (error) throw error;
  return data as import("./types").RescueGroup;
}

export async function updateRescueGroup(id: string, updates: Partial<import("./types").RescueGroup>): Promise<import("./types").RescueGroup> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(updates)) {
    if (k === "id" || k === "created_at") continue;
    clean[k] = typeof v === "string" && v.trim() === "" ? null : v;
  }
  clean.updated_at = new Date().toISOString();
  const { data, error } = await supabase.from("rescue_groups").update(clean).eq("id", id).select().single();
  if (error) throw error;
  return data as import("./types").RescueGroup;
}

export async function deleteRescueGroup(id: string): Promise<void> {
  const { error } = await supabase.from("rescue_groups").delete().eq("id", id);
  if (error) throw error;
}

// ── Transfers ─────────────────────────────────────────────────────────────────

// Generate sequential receipt number TR-YYYY-NNNN by querying the highest
// existing number for this year. Race conditions are negligible at shelter volume.
export async function genTransferReceiptNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `TR-${year}-`;
  const { data } = await supabase
    .from("transfers")
    .select("transfer_number")
    .like("transfer_number", `${prefix}%`)
    .order("transfer_number", { ascending: false })
    .limit(1);
  let seq = 1;
  if (data && (data as { transfer_number: string }[]).length > 0) {
    const last = parseInt(
      ((data as { transfer_number: string }[])[0].transfer_number || "").split("-").pop() || "0",
      10
    );
    if (!isNaN(last)) seq = last + 1;
  }
  return `${prefix}${String(seq).padStart(4, "0")}`;
}

// Returns all transfers that include the given animal_id in their animal_ids array.
export async function fetchTransfersByAnimal(animalId: string): Promise<import("./types").Transfer[]> {
  const { data } = await supabase
    .from("transfers")
    .select("*")
    .order("date", { ascending: false });
  const all = (data as import("./types").Transfer[]) || [];
  return all.filter((t) => (t.animal_ids || []).includes(animalId));
}

export async function fetchTransfers(): Promise<import("./types").Transfer[]> {
  const { data } = await supabase.from("transfers").select("*").order("date", { ascending: false });
  return (data as import("./types").Transfer[]) || [];
}

export async function fetchTransfersByGroup(groupId: string): Promise<import("./types").Transfer[]> {
  const { data } = await supabase.from("transfers").select("*").eq("rescue_group_id", groupId).order("date", { ascending: false });
  return (data as import("./types").Transfer[]) || [];
}

export async function createTransfer(
  transfer: Omit<import("./types").Transfer, "id" | "created_at">,
  animals: import("./types").Animal[]
): Promise<import("./types").Transfer> {
  console.log("[transfer insert data]", JSON.stringify(transfer, null, 2));
  const { data, error } = await supabase.from("transfers").insert(transfer).select().single();
  if (error) {
    console.log("[transfer error]", JSON.stringify(error, null, 2));
    throw error;
  }
  // Update each animal status to Transferred
  const transferDate = transfer.date;
  const groupName = transfer.rescue_group_name || "";
  await Promise.all(
    animals.map((a) =>
      supabase.from("animals").update({
        status: "Transferred",
        transferred_to: groupName,
        transfer_date: transferDate,
        updated_at: new Date().toISOString(),
      }).eq("id", a.id)
    )
  );
  return data as import("./types").Transfer;
}

// ── Return-to-Shelter Intake (animal_intake_history) ─────────────────────────
const RETURN_INTAKE_DATE_FIELDS = ["intake_date", "previous_outcome_date"] as const;
const DANGEROUS_RETURN_REASONS = ["Cruelty Seizure", "Post-Adoption Return"] as const;

// Uploads return-intake photos to the same animal-photos bucket used elsewhere
// and appends them to the animal's own gallery so they show up immediately.
export async function uploadReturnIntakePhotos(animalId: string, files: File[]): Promise<string[]> {
  const urls: string[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const path = `${animalId}/return-intake/${Date.now()}-${i}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const result = await uploadStaffFile("animal-photos", path, file, { contentType: file.type });
    if (result.ok) {
      const { data: urlData } = supabase.storage.from("animal-photos").getPublicUrl(path);
      urls.push(urlData.publicUrl);
    }
  }
  if (urls.length > 0) {
    const { data } = await supabase.from("animals").select("photo_urls, photo_url").eq("id", animalId).single();
    const existing = (data?.photo_urls as string[] | null) || [];
    await supabase.from("animals").update({
      photo_urls: [...existing, ...urls],
      photo_url: data?.photo_url || urls[0],
    }).eq("id", animalId);
  }
  return urls;
}

// All return-intake records across all animals, for reporting (return rate,
// top return reasons, repeat returns).
export async function fetchAllIntakeHistory(): Promise<import("./types").AnimalIntakeHistory[]> {
  const { data } = await supabase.from("animal_intake_history").select("*").order("intake_date", { ascending: false });
  return (data as import("./types").AnimalIntakeHistory[]) || [];
}

export async function fetchIntakeHistory(animalId: string): Promise<import("./types").AnimalIntakeHistory[]> {
  const { data } = await supabase
    .from("animal_intake_history")
    .select("*")
    .eq("animal_id", animalId)
    .order("intake_number", { ascending: false });
  return (data as import("./types").AnimalIntakeHistory[]) || [];
}

// Bulk max intake_number per animal, for the animal-list "Return #N" badge —
// one query instead of one per row.
export async function fetchIntakeHistoryCounts(): Promise<Record<string, number>> {
  const { data } = await supabase.from("animal_intake_history").select("animal_id, intake_number");
  const counts: Record<string, number> = {};
  ((data as { animal_id: string; intake_number: number }[]) || []).forEach((r) => {
    counts[r.animal_id] = Math.max(counts[r.animal_id] || 0, r.intake_number);
  });
  return counts;
}

// What happened last time this animal left our care, for display on the
// return-intake form ("Previous Outcome: Adopted 05/15/2026").
export async function fetchPreviousOutcome(animal: Animal): Promise<{ outcome: string; date?: string }> {
  const status = animal.status;
  if (status === "Adopted") {
    const records = await fetchAdoptionsByAnimal(animal.id);
    return { outcome: "Adopted", date: records[0]?.adoption_date };
  }
  if (status === "Transferred") {
    const records = await fetchTransfersByAnimal(animal.id);
    return { outcome: "Transferred", date: records[0]?.date };
  }
  if (status === "Redeemed") {
    const records = await fetchRedemptions(animal.id);
    return { outcome: "Returned to Owner", date: records[0]?.redemption_date };
  }
  return { outcome: status, date: animal.updated_at };
}

export interface AnimalSearchMatch {
  animal: Animal;
  matchedOn: string;
}

// Search bar for "Check if this animal has been with us before" — matches on
// name, microchip, rabies tag, shelter tag, description, or previous owner name.
export async function searchAnimalsForReturnIntake(query: string): Promise<AnimalSearchMatch[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const like = `%${q}%`;

  const [byFields, byOwner] = await Promise.all([
    supabase
      .from("animals")
      .select("*")
      .or(`name.ilike.${like},microchip.ilike.${like},rabies_tag.ilike.${like},shelter_tag.ilike.${like},markings.ilike.${like},distinguishing_features.ilike.${like}`)
      .limit(25),
    supabase
      .from("people")
      .select("id, first_name, last_name")
      .or(`first_name.ilike.${like},last_name.ilike.${like}`)
      .limit(25),
  ]);

  const matches = new Map<string, AnimalSearchMatch>();
  ((byFields.data as Animal[]) || []).forEach((a) => matches.set(a.id, { animal: a, matchedOn: "Animal record" }));

  const owners = (byOwner.data as { id: string; first_name: string; last_name: string }[]) || [];
  if (owners.length > 0) {
    const { data: links } = await supabase
      .from("animal_people")
      .select("animal_id, person_id")
      .in("person_id", owners.map((p) => p.id));
    const linkRows = (links as { animal_id: string; person_id: string }[]) || [];
    const animalIds = [...new Set(linkRows.map((l) => l.animal_id))].filter((id) => !matches.has(id));
    if (animalIds.length > 0) {
      const { data: linkedAnimals } = await supabase.from("animals").select("*").in("id", animalIds);
      ((linkedAnimals as Animal[]) || []).forEach((a) => {
        const link = linkRows.find((l) => l.animal_id === a.id);
        const owner = link ? owners.find((p) => p.id === link.person_id) : null;
        matches.set(a.id, { animal: a, matchedOn: owner ? `Previous Owner: ${owner.first_name} ${owner.last_name}` : "Previous Owner" });
      });
    }
  }

  return [...matches.values()];
}

// Auto-detect during new intake: does this microchip or rabies tag belong to
// an animal we've already had in our care?
export async function findAnimalByChipOrTag(microchip?: string, rabiesTag?: string): Promise<Animal | null> {
  const chip = microchip?.trim();
  const tag = rabiesTag?.trim();
  if (!chip && !tag) return null;
  const orParts: string[] = [];
  if (chip) orParts.push(`microchip.eq.${chip}`);
  if (tag) orParts.push(`rabies_tag.eq.${tag}`);
  const { data } = await supabase.from("animals").select("*").or(orParts.join(",")).limit(1);
  return ((data as Animal[]) || [])[0] || null;
}

export interface ReturnIntakePayload {
  animalId: string;
  intake_date: string;
  intake_time?: string;
  intake_method?: string;
  return_reason?: string;
  return_reason_notes?: string;
  previous_outcome?: string;
  previous_outcome_date?: string;
  returned_by_type?: string;
  returned_by_name?: string;
  returned_by_phone?: string;
  returned_by_address?: string;
  location_found?: string;
  intake_officer?: string;
  intake_officer_id?: string;
  case_number?: string;
  linked_dispatch_call_id?: string;
  linked_citation_id?: string;
  animal_condition_notes?: string;
  photos?: string[];
  documents?: string[];
  new_status?: string;
  // Condition/behavior fields to refresh on the animal itself (BCS, intake_condition,
  // intake_behavior, injuries, etc.) so the rest of the app reflects the animal's
  // state as of this return rather than its original intake years ago.
  animal_updates?: Partial<Animal>;
}

// Re-intakes an animal already known to MCAS: increments intake_number, writes
// the animal_intake_history row, resets the animal's status/kennel to reflect
// it's back in our care, and adds a system note (popup for the reasons that
// warrant an immediate staff heads-up).
export async function submitReturnIntake(payload: ReturnIntakePayload): Promise<{ historyRecord: import("./types").AnimalIntakeHistory; animal: Animal }> {
  // Before anything is written: the status change below would be rejected, after
  // the intake history row already existed.
  const { data: current, error: currentErr } = await supabase.from("animals").select("id, name, status, kennel").eq("id", payload.animalId).single();
  if (currentErr) throw currentErr;
  if (current.status === "Died in Care") throw new Error("This animal is recorded as Died in Care. An Administrator must correct that record first.");

  const { data: existingRows } = await supabase
    .from("animal_intake_history")
    .select("intake_number")
    .eq("animal_id", payload.animalId)
    .order("intake_number", { ascending: false })
    .limit(1);
  const nextIntakeNumber = (((existingRows as { intake_number: number }[] | null) || [])[0]?.intake_number || 1) + 1;

  const record = nullifyEmptyDates(
    {
      animal_id: payload.animalId,
      intake_number: nextIntakeNumber,
      intake_date: payload.intake_date,
      intake_time: payload.intake_time,
      intake_method: payload.intake_method,
      return_reason: payload.return_reason,
      return_reason_notes: payload.return_reason_notes,
      previous_outcome: payload.previous_outcome,
      previous_outcome_date: payload.previous_outcome_date,
      returned_by_type: payload.returned_by_type,
      returned_by_name: payload.returned_by_name,
      returned_by_phone: payload.returned_by_phone,
      returned_by_address: payload.returned_by_address,
      location_found: payload.location_found,
      intake_officer: payload.intake_officer,
      intake_officer_id: payload.intake_officer_id,
      case_number: payload.case_number,
      linked_dispatch_call_id: payload.linked_dispatch_call_id,
      linked_citation_id: payload.linked_citation_id,
      animal_condition_notes: payload.animal_condition_notes,
      photos: payload.photos || [],
      documents: payload.documents || [],
    },
    RETURN_INTAKE_DATE_FIELDS
  );

  const { data, error } = await supabase.from("animal_intake_history").insert(record).select().single();
  if (error) throw error;

  const updatedAnimal = await updateAnimal(payload.animalId, {
    ...payload.animal_updates,
    status: payload.new_status || "Available",
    kennel: null,
    updated_by: payload.intake_officer,
  });
  await logKennelMoveOrKeep(current, null, "Return intake", { name: payload.intake_officer, id: payload.intake_officer_id });

  const isUrgent = DANGEROUS_RETURN_REASONS.includes(payload.return_reason as typeof DANGEROUS_RETURN_REASONS[number]);
  await addAnimalNoteOrKeep(
    payload.animalId,
    `Returned to care on ${payload.intake_date} — ${payload.return_reason || "Unknown reason"}. Intake #${nextIntakeNumber}. Handled by ${payload.intake_officer || "Unknown"}.`,
    "Intake",
    isUrgent
  );

  return { historyRecord: data as import("./types").AnimalIntakeHistory, animal: updatedAnimal };
}

// ── Volunteer Logs ────────────────────────────────────────────────────────────
export async function fetchVolunteerLogs(opts?: { personId?: string; dateFrom?: string; dateTo?: string; date?: string }): Promise<import("./types").VolunteerLog[]> {
  let q = supabase.from("volunteer_sessions").select("*").order("clock_in", { ascending: false });
  if (opts?.personId)  q = q.eq("person_id", opts.personId);
  if (opts?.date)      q = q.eq("date", opts.date);
  if (opts?.dateFrom)  q = q.gte("date", opts.dateFrom);
  if (opts?.dateTo)    q = q.lte("date", opts.dateTo);
  const { data } = await q;
  return (data as import("./types").VolunteerLog[]) || [];
}

export async function fetchTodayActiveVolunteers(): Promise<import("./types").VolunteerLog[]> {
  const todayStr = new Date().toISOString().split("T")[0];
  const { data } = await supabase
    .from("volunteer_sessions")
    .select("*")
    .eq("date", todayStr)
    .is("clock_out", null)
    .order("clock_in", { ascending: true });
  return (data as import("./types").VolunteerLog[]) || [];
}

export async function fetchActiveVolunteerLog(personId: string): Promise<import("./types").VolunteerLog | null> {
  const { data } = await supabase
    .from("volunteer_sessions")
    .select("*")
    .eq("person_id", personId)
    .is("clock_out", null)
    .order("clock_in", { ascending: false })
    .limit(1);
  return (data as import("./types").VolunteerLog[])?.[0] || null;
}

export async function clockInVolunteer(personId: string, personName: string, task: string): Promise<import("./types").VolunteerLog> {
  const now = new Date();
  const { data, error } = await supabase.from("volunteer_sessions").insert({
    person_id: personId,
    person_name: personName,
    task,
    clock_in: now.toISOString(),
    date: now.toISOString().split("T")[0],
  }).select().single();
  if (error) { console.error("[clockInVolunteer]", error.message); throw error; }
  return data as import("./types").VolunteerLog;
}

export async function clockOutVolunteer(logId: string): Promise<import("./types").VolunteerLog> {
  const { data: existing, error: fetchErr } = await supabase
    .from("volunteer_sessions").select("clock_in").eq("id", logId).single();
  if (fetchErr) throw fetchErr;
  const now = new Date();
  const clockInMs = new Date((existing as { clock_in: string }).clock_in).getTime();
  const hours = Math.round((now.getTime() - clockInMs) / 36000) / 100;
  const { data, error } = await supabase.from("volunteer_sessions").update({
    clock_out: now.toISOString(),
    hours,
  }).eq("id", logId).select().single();
  if (error) { console.error("[clockOutVolunteer]", error.message); throw error; }
  return data as import("./types").VolunteerLog;
}

export interface PersonLookupResult {
  person: import("./types").Person | null;
  debugLog: string[];
}

export async function lookupPersonForKiosk(rawInput: string): Promise<PersonLookupResult> {
  const log: string[] = [];
  const input = rawInput.trim();
  if (!input) return { person: null, debugLog: ["No input provided"] };

  const numericOnly = input.replace(/\D/g, "");
  const num = parseInt(numericOnly, 10);

  // Build every plausible PID format
  const candidates: string[] = [input, input.toUpperCase()];
  if (!isNaN(num) && numericOnly) {
    for (let pad = 3; pad <= 6; pad++) {
      candidates.push(`PID-${String(num).padStart(pad, "0")}`);
    }
    candidates.push(numericOnly);
    candidates.push(String(num).padStart(5, "0"));
    candidates.push(`PID-${numericOnly}`);
  }
  const unique = [...new Set(candidates)];

  log.push(`Typed: "${input}"`);
  log.push(`Candidates: ${unique.join(", ")}`);
  console.log("[lookupPersonForKiosk] input:", input, "candidates:", unique);

  // ── Step 1: pid IN (all candidates) ─────────────────────────────────────────
  const { data: byPid, error: e1 } = await supabase
    .from("people").select("*").in("pid", unique).limit(5);
  log.push(`pid IN query → ${byPid?.length ?? 0} rows${e1 ? ` (err: ${e1.message})` : ""}`);
  console.log("[lookupPersonForKiosk] pid IN:", byPid, e1);
  if (byPid && byPid.length > 0) {
    log.push(`MATCH via pid: ${(byPid[0] as import("./types").Person).first_name} ${(byPid[0] as import("./types").Person).last_name}`);
    return { person: (byPid as import("./types").Person[])[0], debugLog: log };
  }

  // ── Step 2: pid ilike %numericOnly% ─────────────────────────────────────────
  if (numericOnly) {
    const { data: byIlike, error: e2 } = await supabase
      .from("people").select("*").ilike("pid", `%${numericOnly}%`).limit(10);
    log.push(`pid ilike "%${numericOnly}%" → ${byIlike?.length ?? 0} rows${e2 ? ` (err: ${e2.message})` : ""}`);
    console.log("[lookupPersonForKiosk] pid ilike:", byIlike, e2);
    if (byIlike && byIlike.length > 0) {
      const exact = (byIlike as import("./types").Person[]).find(
        (p) => (p.pid || "").replace(/\D/g, "") === numericOnly
      );
      const hit = exact || (byIlike as import("./types").Person[])[0];
      log.push(`MATCH via pid ilike: ${hit.first_name} ${hit.last_name} (pid=${hit.pid})`);
      return { person: hit, debugLog: log };
    }
  }

  // ── Step 3: people.id exact match (UUID barcode scan) ───────────────────────
  {
    const { data: byId, error: e3 } = await supabase
      .from("people").select("*").eq("id", input).limit(1);
    log.push(`id exact "${input}" → ${byId?.length ?? 0} rows${e3 ? ` (err: ${e3.message})` : ""}`);
    console.log("[lookupPersonForKiosk] id exact:", byId, e3);
    if (byId && byId.length > 0) {
      log.push(`MATCH via id: ${(byId[0] as import("./types").Person).first_name}`);
      return { person: (byId as import("./types").Person[])[0], debugLog: log };
    }
  }

  // ── Step 4: barcode_id column ────────────────────────────────────────────────
  try {
    const { data: byBarcode, error: e4 } = await supabase
      .from("people").select("*").eq("barcode_id", input).limit(1);
    log.push(`barcode_id "${input}" → ${byBarcode?.length ?? 0} rows${e4 ? ` (err: ${e4.message})` : ""}`);
    console.log("[lookupPersonForKiosk] barcode_id:", byBarcode, e4);
    if (byBarcode && byBarcode.length > 0) {
      log.push(`MATCH via barcode_id`);
      return { person: (byBarcode as import("./types").Person[])[0], debugLog: log };
    }
  } catch (e) {
    log.push(`barcode_id query error: ${e}`);
  }

  log.push("NO MATCH FOUND");
  console.log("[lookupPersonForKiosk] no match. Full log:", log);
  return { person: null, debugLog: log };
}

// ── Volunteer session management (staff edits) ────────────────────────────────
export async function updateVolunteerSession(
  id: string,
  updates: { clock_in?: string; clock_out?: string; task?: string; notes?: string }
): Promise<import("./types").VolunteerLog> {
  const patch: Record<string, unknown> = { ...updates, manually_edited: true };
  if (updates.clock_in && updates.clock_out) {
    const ms = new Date(updates.clock_out).getTime() - new Date(updates.clock_in).getTime();
    patch.hours = Math.round(ms / 36000) / 100;
  }
  const { data, error } = await supabase
    .from("volunteer_sessions").update(patch).eq("id", id).select().single();
  if (error) throw error;
  return data as import("./types").VolunteerLog;
}

export async function deleteVolunteerSession(id: string): Promise<void> {
  const { error } = await supabase.from("volunteer_sessions").delete().eq("id", id);
  if (error) throw error;
}

export async function addManualSession(payload: {
  person_id: string; person_name: string; task: string;
  clock_in: string; clock_out: string; date: string; notes?: string;
}): Promise<import("./types").VolunteerLog> {
  const ms = new Date(payload.clock_out).getTime() - new Date(payload.clock_in).getTime();
  const hours = Math.round(ms / 36000) / 100;
  const { data, error } = await supabase
    .from("volunteer_sessions")
    .insert({ ...payload, hours, is_manual: true })
    .select().single();
  if (error) throw error;
  return data as import("./types").VolunteerLog;
}

// Keep the old function as a thin wrapper for non-kiosk callers
export async function fetchPersonByPid(rawInput: string): Promise<import("./types").Person | null> {
  const { person } = await lookupPersonForKiosk(rawInput);
  return person;
}

// ── Animal search ─────────────────────────────────────────────────────────────
export async function searchAnimals(q: string): Promise<Animal[]> {
  if (!q.trim()) return [];
  const lo = q.toLowerCase();
  const { data } = await supabase
    .from("animals")
    .select("id,name,species,breed,color,sex,status,microchip,kennel,intake_date")
    .order("created_at", { ascending: false })
    .limit(200);
  const rows = (data as Animal[]) || [];
  return rows.filter((a) =>
    a.id.toLowerCase().includes(lo) ||
    (a.name || "").toLowerCase().includes(lo) ||
    (a.microchip || "").toLowerCase().includes(lo)
  ).slice(0, 10);
}

// ── Redemptions ───────────────────────────────────────────────────────────────
const REDEMPTION_DATE_FIELDS = ["redemption_date"] as const;

export async function createRedemption(data: Omit<import("./types").Redemption, "id" | "created_at">): Promise<import("./types").Redemption> {
  if (!data.person_id) {
    throw new Error("An owner must be attached to complete this redemption.");
  }
  const { data: row, error } = await supabase.from("redemptions").insert(nullifyEmptyDates(data, REDEMPTION_DATE_FIELDS)).select().single();
  if (error) {
    console.error("[createRedemption] Supabase error:", error.message, error.hint);
    throw error;
  }
  return row as import("./types").Redemption;
}

export async function fetchRedemptions(animalId?: string): Promise<import("./types").Redemption[]> {
  let q = supabase.from("redemptions").select("*").order("redemption_date", { ascending: false });
  if (animalId) q = q.eq("animal_id", animalId);
  const { data } = await q;
  return (data as import("./types").Redemption[]) || [];
}

export async function linkAnimalToPerson(animalId: string, personId: string, role = "Owner"): Promise<void> {
  await supabase.from("animal_people").upsert({ animal_id: animalId, person_id: personId, role });
}

export async function unlinkAnimalFromPerson(animalId: string, personId: string): Promise<void> {
  await supabase.from("animal_people").delete().eq("animal_id", animalId).eq("person_id", personId);
}

export async function fetchPeopleForAnimal(animalId: string): Promise<import("./types").AnimalPerson[]> {
  const { data: links } = await supabase.from("animal_people").select("*").eq("animal_id", animalId);
  if (!links?.length) return [];
  const personIds = links.map((l: Record<string, unknown>) => l.person_id as string);
  const { data: peopleRows } = await supabase.from("people").select("*").in("id", personIds);
  const peopleMap = new Map((peopleRows || []).map((p: Record<string, unknown>) => [p.id as string, p as unknown as Person]));
  return links.map((l: Record<string, unknown>) => ({
    animal_id: l.animal_id as string,
    person_id: l.person_id as string,
    role: (l.role as string) || "Owner",
    person: peopleMap.get(l.person_id as string),
  }));
}

export async function fetchAnimalsForPerson(personId: string): Promise<import("./types").AnimalPerson[]> {
  const { data: links } = await supabase.from("animal_people").select("*").eq("person_id", personId);
  if (!links?.length) return [];
  const animalIds = links.map((l: Record<string, unknown>) => l.animal_id as string);
  const { data: animalRows } = await supabase.from("animals").select("*").in("id", animalIds);
  const animalMap = new Map((animalRows || []).map((a: Record<string, unknown>) => [a.id as string, a as unknown as Animal]));
  return links.map((l: Record<string, unknown>) => ({
    animal_id: l.animal_id as string,
    person_id: l.person_id as string,
    role: (l.role as string) || "Owner",
    animal: animalMap.get(l.animal_id as string),
  }));
}

// ── Duplicate detection ──────────────────────────────────────────────────────

export async function findDuplicatePerson(phone?: string, email?: string, idNumber?: string): Promise<Person | null> {
  const cleanPhone = (phone || "").replace(/\D/g, "");
  const cleanEmail = (email || "").trim().toLowerCase();
  const cleanId = (idNumber || "").trim().toUpperCase();
  if (!cleanPhone && !cleanEmail && !cleanId) return null;
  const { data } = await supabase.from("people").select("*").limit(500);
  const rows = (data as Person[]) || [];
  const match = rows.find((p) => {
    const pPhone = (p.phone || "").replace(/\D/g, "");
    const pEmail = (p.email || "").trim().toLowerCase();
    const pId = (p.id_number || "").trim().toUpperCase();
    return (cleanPhone && pPhone && pPhone === cleanPhone) || (cleanEmail && pEmail && pEmail === cleanEmail) || (cleanId && pId && pId === cleanId);
  });
  return match || null;
}

export async function findDuplicateAnimalByMicrochip(microchip: string): Promise<Animal | null> {
  const chip = microchip.trim();
  if (!chip) return null;
  const { data } = await supabase.from("animals").select("*").eq("microchip", chip).limit(1);
  return (data?.[0] as Animal) || null;
}

// ── Volunteer helpers ─────────────────────────────────────────────────────────
export async function genNextPid(): Promise<string> {
  const { data } = await supabase
    .from("people")
    .select("pid")
    .like("pid", "PID-%")
    .order("pid", { ascending: false })
    .limit(20);
  const rows = (data as { pid: string }[]) || [];
  let maxNum = 0;
  for (const row of rows) {
    const n = parseInt((row.pid || "").replace(/^PID-/, ""), 10);
    if (!isNaN(n) && n > maxNum) maxNum = n;
  }
  return `PID-${String(maxNum + 1).padStart(5, "0")}`;
}

// ── Volunteer Announcements ───────────────────────────────────────────────────
export async function fetchVolunteerAnnouncements(): Promise<string> {
  try {
    const { data } = await supabase.from("shelter_config").select("config_data").eq("id", 5).maybeSingle();
    return (data as { config_data: { text?: string } } | null)?.config_data?.text || "";
  } catch { return ""; }
}

export async function saveVolunteerAnnouncements(text: string): Promise<void> {
  await supabase.from("shelter_config").upsert({ id: 5, config_data: { text }, updated_at: new Date().toISOString() });
}

// ── Volunteer Roster ──────────────────────────────────────────────────────────
/**
 * Everyone marked Volunteer or Volunteer (Inactive) in people, and the ids of
 * those with a Volunteer Agreement & Release form linked to them. Complete or
 * it throws: a failed read must never print as an empty roster.
 */
export async function fetchVolunteerRoster(): Promise<{ people: RosterPerson[]; releaseOnFile: Set<string> }> {
  const [people, forms] = await Promise.all([
    fetchEveryRow<RosterPerson>((from, to) => supabase
      .from("people")
      .select("id, first_name, last_name, phone, email, emergency_contact_name, emergency_contact_phone, date_added, role", { count: "exact" })
      .in("role", [ACTIVE_VOLUNTEER_ROLE, INACTIVE_VOLUNTEER_ROLE])
      .order("id").range(from, to)),
    fetchEveryRow<{ linked_person_id: string | null; linked_person_ids: string[] | null }>((from, to) => supabase
      .from("forms")
      .select("linked_person_id, linked_person_ids", { count: "exact" })
      .eq("form_type", "volunteer_agreement")
      .order("id").range(from, to)),
  ]);
  const releaseOnFile = new Set<string>();
  for (const f of forms) for (const id of [f.linked_person_id, ...(f.linked_person_ids || [])]) if (id) releaseOnFile.add(id);
  return { people, releaseOnFile };
}

// ── Volunteer Applications ────────────────────────────────────────────────────
export async function fetchVolunteerApplications(): Promise<import("./types").VolunteerApplication[]> {
  console.log("[applications] fetching volunteer_applications...");
  const { data, error } = await supabase
    .from("volunteer_applications")
    .select("*")
    .order("submitted_at", { ascending: false });

  console.log("[applications] result:", JSON.stringify(data), "error:", JSON.stringify(error));
  if (error) {
    console.error("[applications] Supabase error:", error.message, error.details, error.hint);
    return [];
  }
  return (data as import("./types").VolunteerApplication[]) || [];
}

export async function createVolunteerApplication(
  app: Omit<import("./types").VolunteerApplication, "id" | "submitted_at">
): Promise<import("./types").VolunteerApplication> {
  const payload = nullifyEmptyBooleans(
    nullifyEmptyDates(app, VOLUNTEER_APP_DATE_FIELDS),
    VOLUNTEER_APP_BOOL_FIELDS
  );
  console.log("[volunteer-apply] insert data:", JSON.stringify(payload, null, 2));
  const { data, error } = await supabase
    .from("volunteer_applications")
    .insert(payload)
    .select()
    .single();
  if (error) {
    console.error("[volunteer-apply] Supabase error:", error.message, error.details, error.hint);
    throw error;
  }
  return data as import("./types").VolunteerApplication;
}

export async function updateVolunteerApplication(
  id: string,
  updates: Partial<import("./types").VolunteerApplication>
): Promise<import("./types").VolunteerApplication> {
  const payload = nullifyEmptyBooleans(
    nullifyEmptyDates(updates, VOLUNTEER_APP_DATE_FIELDS),
    VOLUNTEER_APP_BOOL_FIELDS
  );
  const { data, error } = await supabase
    .from("volunteer_applications")
    .update(payload)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as import("./types").VolunteerApplication;
}

// ── Adoption Applications ─────────────────────────────────────────────────────
export async function fetchAdoptionApplications(): Promise<import("./types").AdoptionApplication[]> {
  const { data } = await supabase
    .from("adoption_applications")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as import("./types").AdoptionApplication[]) || [];
}

export async function createAdoptionApplication(
  app: Omit<import("./types").AdoptionApplication, "id" | "created_at">
): Promise<import("./types").AdoptionApplication> {
  const { data, error } = await supabase
    .from("adoption_applications")
    .insert(app)
    .select()
    .single();
  if (error) throw error;
  return data as import("./types").AdoptionApplication;
}

export async function updateAdoptionApplication(
  id: string,
  updates: Partial<import("./types").AdoptionApplication>
): Promise<import("./types").AdoptionApplication> {
  const { data, error } = await supabase
    .from("adoption_applications")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as import("./types").AdoptionApplication;
}

// ── Departure Receipts ────────────────────────────────────────────────────────
export async function createDepartureReceipt(
  receipt: Omit<import("./types").DepartureReceipt, "id" | "created_at" | "receipt_number">
): Promise<import("./types").DepartureReceipt> {
  // Generate sequential receipt number: REC-YYYY-NNNN
  const year = new Date().getFullYear();
  const { count } = await supabase
    .from("departure_receipts")
    .select("*", { count: "exact", head: true })
    .gte("created_at", `${year}-01-01`);
  const seq = String((count ?? 0) + 1).padStart(4, "0");
  const receipt_number = `REC-${year}-${seq}`;
  const id = genId();
  const insertData = { ...receipt, id, receipt_number };
  console.log("[departure receipt insert data]", JSON.stringify(insertData, null, 2));
  const { data, error } = await supabase
    .from("departure_receipts")
    .insert(insertData)
    .select()
    .single();
  console.log("[departure receipt error]", JSON.stringify(error, null, 2));
  if (error) throw error;
  return data as import("./types").DepartureReceipt;
}

export async function fetchDepartureReceiptsByAnimal(
  animalId: string
): Promise<import("./types").DepartureReceipt[]> {
  const { data } = await supabase
    .from("departure_receipts")
    .select("*")
    .eq("animal_id", animalId)
    .order("created_at", { ascending: false });
  return (data as import("./types").DepartureReceipt[]) || [];
}

export async function fetchDepartureReceipts(filters?: {
  dateFrom?: string;
  dateTo?: string;
  departureType?: string;
  officerName?: string;
  personId?: string;
}): Promise<import("./types").DepartureReceipt[]> {
  let q = supabase.from("departure_receipts").select("*").order("created_at", { ascending: false });
  if (filters?.dateFrom) q = q.gte("departure_date", filters.dateFrom);
  if (filters?.dateTo)   q = q.lte("departure_date", filters.dateTo + "T23:59:59");
  if (filters?.departureType && filters.departureType !== "All") q = q.eq("departure_type", filters.departureType);
  if (filters?.officerName && filters.officerName !== "All") q = q.eq("officer_name", filters.officerName);
  if (filters?.personId) q = q.eq("person_id", filters.personId);
  const { data } = await q;
  return (data as import("./types").DepartureReceipt[]) || [];
}

// ── Adoption Receipt Reprints ──────────────────────────────────────────────────
export async function logAdoptionReceiptReprint(payload: {
  adoptionId: string;
  animalId?: string;
  reprintedBy: string;
  reason?: string;
}): Promise<void> {
  await supabase.from("adoption_receipt_reprints").insert({
    adoption_id: payload.adoptionId,
    animal_id: payload.animalId,
    reprinted_by: payload.reprintedBy,
    reason: payload.reason || undefined,
  });
}

export async function fetchReprintsForReceipt(receiptId: string): Promise<import("./types").AdoptionReceiptReprint[]> {
  const { data } = await supabase
    .from("adoption_receipt_reprints")
    .select("*")
    .eq("adoption_id", receiptId)
    .order("reprinted_at", { ascending: false });
  return (data as import("./types").AdoptionReceiptReprint[]) || [];
}

export async function fetchFormsByLinked(opts: { callId?: string; animalId?: string; personId?: string }): Promise<import("./types").ShelterForm[]> {
  if (opts.callId) {
    const { data } = await supabase.from("forms").select("*").eq("linked_call_id", opts.callId).order("created_at", { ascending: false });
    return (data as import("./types").ShelterForm[]) || [];
  }
  if (opts.animalId) {
    const { data } = await supabase.from("forms").select("*").eq("linked_animal_id", opts.animalId).order("created_at", { ascending: false });
    return (data as import("./types").ShelterForm[]) || [];
  }
  if (opts.personId) {
    const { data } = await supabase.from("forms").select("*").eq("linked_person_id", opts.personId).order("created_at", { ascending: false });
    return (data as import("./types").ShelterForm[]) || [];
  }
  return [];
}

// ── Microchip Registry ────────────────────────────────────────────────────────

/**
 * Search the internal registry + the animals table for a chip number.
 * Returns the registry entry (with owner info) and/or the matching animal record.
 */
export async function lookupMicrochip(chipNumber: string): Promise<{
  registration: MicrochipRegistration | null;
  animal: Animal | null;
}> {
  const q = chipNumber.trim();
  if (!q) return { registration: null, animal: null };

  const [regRes, animalRes] = await Promise.all([
    supabase.from("microchip_registry").select("*").ilike("chip_number", q).limit(1),
    supabase.from("animals").select("*").ilike("microchip", q).limit(1),
  ]);

  return {
    registration: (regRes.data?.[0] as MicrochipRegistration) ?? null,
    animal:       (animalRes.data?.[0] as Animal) ?? null,
  };
}

/** Create or update a registry entry. Upserts on chip_number. */
export async function upsertMicrochipRegistration(
  reg: Omit<MicrochipRegistration, "id" | "created_at">
): Promise<MicrochipRegistration> {
  const { data, error } = await supabase
    .from("microchip_registry")
    .upsert({ ...reg, updated_at: new Date().toISOString() }, { onConflict: "chip_number" })
    .select()
    .single();
  if (error) throw error;
  return data as MicrochipRegistration;
}

// ── Foster Care ────────────────────────────────────────────────────────────────

export async function fetchActiveFosterPlacements(): Promise<FosterPlacement[]> {
  const { data } = await supabase
    .from("foster_placements")
    .select("*")
    .eq("status", "Active")
    .order("start_date", { ascending: false });
  return (data as FosterPlacement[]) ?? [];
}

export async function fetchFosterPlacementsByAnimal(animalId: string): Promise<FosterPlacement[]> {
  const { data } = await supabase
    .from("foster_placements")
    .select("*")
    .eq("animal_id", animalId)
    .order("start_date", { ascending: false });
  return (data as FosterPlacement[]) ?? [];
}

export async function fetchFosterPlacementsByParent(parentId: string): Promise<FosterPlacement[]> {
  const { data } = await supabase
    .from("foster_placements")
    .select("*")
    .eq("foster_parent_id", parentId)
    .order("start_date", { ascending: false });
  return (data as FosterPlacement[]) ?? [];
}

export async function createFosterPlacement(
  p: Omit<FosterPlacement, "id" | "created_at" | "updated_at">
): Promise<FosterPlacement> {
  const { data, error } = await supabase
    .from("foster_placements")
    .insert({ ...nullifyEmptyDates(p, FOSTER_DATE_FIELDS), created_by: getSessionUserName() })
    .select()
    .single();
  if (error) throw error;
  return data as FosterPlacement;
}

export async function updateFosterPlacement(
  id: string,
  updates: Partial<FosterPlacement>
): Promise<FosterPlacement> {
  const { data, error } = await supabase
    .from("foster_placements")
    .update({ ...nullifyEmptyDates(updates, FOSTER_DATE_FIELDS), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as FosterPlacement;
}

export async function fetchFosterUpdatesByPlacement(placementId: string): Promise<FosterUpdate[]> {
  const { data } = await supabase
    .from("foster_updates")
    .select("*")
    .eq("placement_id", placementId)
    .order("created_at", { ascending: false });
  return (data as FosterUpdate[]) ?? [];
}

export async function fetchFosterUpdatesByAnimal(animalId: string): Promise<FosterUpdate[]> {
  const { data } = await supabase
    .from("foster_updates")
    .select("*")
    .eq("animal_id", animalId)
    .order("created_at", { ascending: false });
  return (data as FosterUpdate[]) ?? [];
}

export async function createFosterUpdate(
  u: Omit<FosterUpdate, "id" | "created_at">
): Promise<FosterUpdate> {
  const { data, error } = await supabase.from("foster_updates").insert(u).select().single();
  if (error) throw error;
  return data as FosterUpdate;
}

export async function fetchFosterCheckinsByPlacement(placementId: string): Promise<FosterCheckin[]> {
  const { data } = await supabase
    .from("foster_checkins")
    .select("*")
    .eq("placement_id", placementId)
    .order("checked_at", { ascending: false });
  return (data as FosterCheckin[]) ?? [];
}

export async function createFosterCheckin(
  c: Omit<FosterCheckin, "id">
): Promise<FosterCheckin> {
  const { data, error } = await supabase.from("foster_checkins").insert(c).select().single();
  if (error) throw error;
  return data as FosterCheckin;
}

export async function fetchFosterApplications(): Promise<FosterApplication[]> {
  const { data, error } = await supabase
    .from("foster_applications")
    .select("*")
    .order("created_at", { ascending: false });
  console.log("[foster apps] result:", data, error);
  return (data as FosterApplication[]) ?? [];
}

export async function createFosterApplication(
  app: Omit<FosterApplication, "id" | "created_at">
): Promise<FosterApplication> {
  console.log("[foster-apply] insert data:", JSON.stringify(app, null, 2));
  const { data, error } = await supabase.from("foster_applications").insert(app).select().single();
  if (error) {
    console.error("[foster-apply] Supabase error:", error.message, error.details);
    throw error;
  }
  return data as FosterApplication;
}

export async function updateFosterApplication(
  id: string,
  updates: Partial<FosterApplication>
): Promise<FosterApplication> {
  const { data, error } = await supabase
    .from("foster_applications")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as FosterApplication;
}

export async function fetchFosterParents(): Promise<Person[]> {
  const { data } = await supabase
    .from("people")
    .select("*")
    .eq("role", "Foster Parent")
    .order("last_name");
  return (data as Person[]) ?? [];
}

export async function fetchFosterSupplyRequests(
  opts: { status?: string } = {}
): Promise<FosterSupplyRequest[]> {
  let q = supabase.from("foster_supply_requests").select("*").order("created_at", { ascending: false });
  if (opts.status) q = q.eq("status", opts.status);
  const { data } = await q;
  return (data as FosterSupplyRequest[]) ?? [];
}

export async function createFosterSupplyRequest(
  req: Omit<FosterSupplyRequest, "id" | "created_at">
): Promise<FosterSupplyRequest> {
  const { data, error } = await supabase.from("foster_supply_requests").insert(req).select().single();
  if (error) throw error;
  return data as FosterSupplyRequest;
}

export async function updateFosterSupplyRequest(
  id: string,
  updates: Partial<FosterSupplyRequest>
): Promise<FosterSupplyRequest> {
  const { data, error } = await supabase
    .from("foster_supply_requests")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as FosterSupplyRequest;
}

/** Fetch registry entries with optional filters. */
export async function fetchMicrochipRegistry(
  opts: { status?: string; species?: string; from?: string; to?: string } = {}
): Promise<MicrochipRegistration[]> {
  let q = supabase.from("microchip_registry").select("*").order("created_at", { ascending: false });
  if (opts.status)  q = q.eq("status", opts.status);
  if (opts.species) q = q.eq("species", opts.species);
  if (opts.from)    q = q.gte("registration_date", opts.from);
  if (opts.to)      q = q.lte("registration_date", opts.to);
  const { data } = await q;
  return (data as MicrochipRegistration[]) ?? [];
}

/** Log a chip search event (used for analytics / search history). */
export async function logMicrochipSearch(entry: Omit<MicrochipSearch, "id" | "searched_at">): Promise<void> {
  await supabase.from("microchip_searches").insert(entry);
}

/** Fetch recent chip search history. */
export async function fetchMicrochipSearchHistory(limit = 100): Promise<MicrochipSearch[]> {
  const { data } = await supabase
    .from("microchip_searches")
    .select("*")
    .order("searched_at", { ascending: false })
    .limit(limit);
  return (data as MicrochipSearch[]) ?? [];
}

// ── Lost & Found (staff-side — uses main supabase client) ──────────────────

export async function fetchLostFoundReports(
  opts: { type?: string; status?: string; limit?: number } = {}
): Promise<LostFoundReport[]> {
  let q = supabase
    .from("lost_found_reports")
    .select("*")
    .order("created_at", { ascending: false });
  if (opts.type)   q = q.eq("type", opts.type);
  if (opts.status) q = q.eq("status", opts.status);
  if (opts.limit)  q = q.limit(opts.limit);
  const { data } = await q;
  return (data as LostFoundReport[]) ?? [];
}

export async function updateLostFoundReport(
  id: string,
  updates: Partial<LostFoundReport>
): Promise<LostFoundReport> {
  const { data, error } = await supabase
    .from("lost_found_reports")
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as LostFoundReport;
}

export async function fetchLostFoundMatches(
  reportId: string
): Promise<LostFoundMatch[]> {
  const { data } = await supabase
    .from("lost_found_matches")
    .select("*")
    .or(`lost_report_id.eq.${reportId},found_report_id.eq.${reportId}`)
    .order("match_score", { ascending: false });
  return (data as LostFoundMatch[]) ?? [];
}

export async function updateLostFoundMatch(
  id: string,
  updates: Partial<LostFoundMatch>
): Promise<void> {
  await supabase.from("lost_found_matches").update(updates).eq("id", id);
}

// ── Pet License Registry ──────────────────────────────────────────────────────

export async function fetchPetLicenses(
  opts: { search?: string; status?: string; species?: string; year?: number; limit?: number } = {}
): Promise<PetLicense[]> {
  let q = supabase.from("pet_licenses").select("*").order("expiration_date", { ascending: true });
  if (opts.status && opts.status !== "All") q = q.eq("status", opts.status);
  if (opts.species) q = q.eq("species", opts.species);
  if (opts.year) {
    q = q.gte("issue_date", `${opts.year}-01-01`).lte("issue_date", `${opts.year}-12-31`);
  }
  if (opts.limit) q = q.limit(opts.limit);
  const { data } = await q;
  const results = (data as PetLicense[]) ?? [];
  if (!opts.search?.trim()) return results;
  const s = opts.search.toLowerCase();
  return results.filter(
    (l) =>
      (l.license_number ?? "").toLowerCase().includes(s) ||
      (l.owner_name ?? "").toLowerCase().includes(s) ||
      (l.pet_name ?? "").toLowerCase().includes(s) ||
      (l.owner_address ?? "").toLowerCase().includes(s) ||
      (l.microchip_number ?? "").toLowerCase().includes(s)
  );
}

export async function fetchLicensesByAnimal(animalId: string): Promise<PetLicense[]> {
  const { data } = await supabase.from("pet_licenses").select("*").eq("animal_id", animalId).order("expiration_date", { ascending: false });
  return (data as PetLicense[]) ?? [];
}

export async function fetchLicensesByPerson(personId: string): Promise<PetLicense[]> {
  const { data } = await supabase.from("pet_licenses").select("*").eq("person_id", personId).order("expiration_date", { ascending: false });
  return (data as PetLicense[]) ?? [];
}

export async function createPetLicense(
  license: Omit<PetLicense, "id" | "created_at" | "updated_at">
): Promise<PetLicense> {
  const { data, error } = await supabase.from("pet_licenses").insert(nullifyEmptyDates(license, LICENSE_DATE_FIELDS)).select().single();
  if (error) throw error;
  return data as PetLicense;
}

export async function updatePetLicense(
  id: string,
  updates: Partial<PetLicense>
): Promise<PetLicense> {
  const { data, error } = await supabase
    .from("pet_licenses")
    .update({ ...nullifyEmptyDates(updates, LICENSE_DATE_FIELDS), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as PetLicense;
}

export async function deletePetLicense(id: string): Promise<void> {
  await supabase.from("pet_licenses").delete().eq("id", id);
}

/** Bulk-insert licenses; skips any whose license_number already exists. */
export async function bulkCreatePetLicenses(
  licenses: Omit<PetLicense, "id" | "created_at" | "updated_at">[]
): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped  = 0;
  for (const lic of licenses) {
    const { error } = await supabase.from("pet_licenses").insert(lic);
    if (error?.code === "23505") skipped++;   // unique violation
    else if (!error) inserted++;
    else skipped++;
  }
  return { inserted, skipped };
}

// ── Citizen Reports ───────────────────────────────────────────────────────────

export async function fetchCitizenReports(filters?: {
  status?: string;
  reportType?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<CitizenReport[]> {
  let q = supabase.from("citizen_reports").select("*").order("created_at", { ascending: false });
  if (filters?.status && filters.status !== "All") q = q.eq("status", filters.status);
  if (filters?.reportType && filters.reportType !== "All") q = q.eq("report_type", filters.reportType);
  if (filters?.dateFrom) q = q.gte("created_at", filters.dateFrom);
  if (filters?.dateTo) q = q.lte("created_at", filters.dateTo + "T23:59:59");
  const { data } = await q;
  return (data || []) as CitizenReport[];
}

export async function fetchCitizenReport(id: string): Promise<CitizenReport | null> {
  const { data } = await supabase.from("citizen_reports").select("*").eq("id", id).single();
  return data as CitizenReport | null;
}

export async function updateCitizenReport(id: string, updates: Partial<CitizenReport>): Promise<CitizenReport> {
  const { data, error } = await supabase
    .from("citizen_reports")
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as CitizenReport;
}

export async function countNewCitizenReports(): Promise<number> {
  const { count } = await supabase
    .from("citizen_reports")
    .select("*", { count: "exact", head: true })
    .eq("status", "New");
  return count ?? 0;
}

// ── Witness Statements ────────────────────────────────────────────────────────
const WITNESS_STATEMENT_DATE_FIELDS = ["incident_date"] as const;

async function genWitnessRefNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const { count } = await supabase.from("witness_statements").select("*", { count: "exact", head: true });
  return `WS-${year}-${String((count || 0) + 1).padStart(4, "0")}`;
}

export async function createWitnessStatement(
  ws: Omit<WitnessStatement, "id" | "reference_number" | "submitted_at" | "created_at" | "status">
): Promise<WitnessStatement> {
  const reference_number = await genWitnessRefNumber();
  const payload = nullifyEmptyDates({ ...ws, reference_number, status: "New" }, WITNESS_STATEMENT_DATE_FIELDS);
  const { data, error } = await supabase.from("witness_statements").insert(payload).select().single();
  if (error) throw error;
  return data as WitnessStatement;
}

export async function fetchWitnessStatements(filters?: { status?: string }): Promise<WitnessStatement[]> {
  let q = supabase.from("witness_statements").select("*").order("submitted_at", { ascending: false });
  if (filters?.status && filters.status !== "All") q = q.eq("status", filters.status);
  const { data } = await q;
  return (data || []) as WitnessStatement[];
}

export async function fetchWitnessStatement(id: string): Promise<WitnessStatement | null> {
  const { data } = await supabase.from("witness_statements").select("*").eq("id", id).single();
  return data as WitnessStatement | null;
}

export async function updateWitnessStatement(id: string, updates: Partial<WitnessStatement>): Promise<WitnessStatement> {
  const { data, error } = await supabase
    .from("witness_statements")
    .update(updates)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as WitnessStatement;
}

export async function countNewWitnessStatements(): Promise<number> {
  const { count } = await supabase
    .from("witness_statements")
    .select("*", { count: "exact", head: true })
    .eq("status", "New");
  return count ?? 0;
}

export async function fetchWitnessStatementsByCall(callId: string): Promise<WitnessStatement[]> {
  const { data } = await supabase
    .from("witness_statements")
    .select("*")
    .eq("dispatch_call_id", callId)
    .order("submitted_at", { ascending: false });
  return (data || []) as WitnessStatement[];
}

// ── Drug Log ──────────────────────────────────────────────────────────────────

export async function fetchDrugInventory(): Promise<DrugInventory[]> {
  const { data } = await supabase.from("drug_inventory").select("*").order("created_at", { ascending: false });
  return (data || []) as DrugInventory[];
}

export async function createDrugInventory(entry: Partial<DrugInventory>): Promise<DrugInventory> {
  const { data, error } = await supabase.from("drug_inventory").insert(entry).select().single();
  if (error) throw error;
  return data as DrugInventory;
}

export async function updateDrugInventory(id: string, updates: Partial<DrugInventory>): Promise<DrugInventory> {
  const { data, error } = await supabase.from("drug_inventory").update(updates).eq("id", id).select().single();
  if (error) throw error;
  return data as DrugInventory;
}

export async function fetchEuthanasiaLog(filters?: { dateFrom?: string; dateTo?: string; species?: string; staffId?: string; animalId?: string }): Promise<EuthanasiaLog[]> {
  let q = supabase.from("euthanasia_log").select("*").order("created_at", { ascending: false });
  if (filters?.dateFrom) q = q.gte("log_date", filters.dateFrom);
  if (filters?.dateTo)   q = q.lte("log_date", filters.dateTo);
  if (filters?.species && filters.species !== "All") q = q.eq("species", filters.species);
  if (filters?.staffId)  q = q.eq("administered_by_id", filters.staffId);
  if (filters?.animalId) q = q.eq("animal_id", filters.animalId);
  const { data } = await q;
  return (data || []) as EuthanasiaLog[];
}

export async function createEuthanasiaLogEntry(entry: Partial<EuthanasiaLog>): Promise<EuthanasiaLog> {
  const { data, error } = await supabase.from("euthanasia_log").insert(entry).select().single();
  if (error) throw error;
  return data as EuthanasiaLog;
}

export async function fetchDrugReconciliations(): Promise<DrugReconciliation[]> {
  const { data } = await supabase.from("drug_reconciliation").select("*").order("created_at", { ascending: false });
  return (data || []) as DrugReconciliation[];
}

export async function createDrugReconciliation(entry: Partial<DrugReconciliation>): Promise<DrugReconciliation> {
  const { data, error } = await supabase.from("drug_reconciliation").insert(entry).select().single();
  if (error) throw error;
  return data as DrugReconciliation;
}

// ── Kennel Move History ──────────────────────────────────────────────────────

export interface KennelMove {
  id: string;
  animal_id: string;
  animal_name?: string;
  from_kennel?: string;
  to_kennel?: string;
  moved_by: string;
  moved_by_id?: string;
  reason?: string;
  moved_at?: string;
}

// Call only after the move itself has saved. Throws if the history row was not
// written: the move stands, and the caller must say the log is missing it.
export async function logKennelMove(move: Omit<KennelMove, "id" | "moved_at"> & { id?: string; moved_at?: string }): Promise<void> {
  const { error } = await supabase.from("kennel_move_history").insert(move);
  // Duplicate id: an earlier attempt landed and only its response was lost.
  if (error && !(move.id && error.code === "23505")) throw error;
}

// For a kennel change inside a larger workflow (adoption, return, return intake)
// that has already saved. Never throws: staff would repeat the workflow. A
// failed row goes to the unsaved-records banner for retry.
export async function logKennelMoveOrKeep(
  animal: { id: string; name?: string; kennel?: string | null },
  to: string | null | undefined,
  reason: string,
  by?: { name?: string; id?: string }
): Promise<void> {
  if ((to || "") === (animal.kennel || "")) return;
  const row: KennelMoveRow = {
    id: crypto.randomUUID(),
    animal_id: animal.id,
    animal_name: animal.name,
    from_kennel: animal.kennel || "Unassigned",
    to_kennel: to || "Unassigned",
    moved_by: by?.name || getSessionUserName(),
    moved_by_id: by?.id || getCurrentUser()?.id,
    reason,
    moved_at: new Date().toISOString(),
  };
  try {
    await logKennelMove(row);
  } catch (e) {
    console.error("[kennel history] not saved:", e);
    keepUnsavedMove(row, errorMessage(e));
  }
}

export async function fetchKennelMoves(animalId: string): Promise<KennelMove[]> {
  const { data, error } = await supabase.from("kennel_move_history").select("*").eq("animal_id", animalId).order("moved_at", { ascending: false });
  if (error) throw error;
  return (data || []) as KennelMove[];
}

export async function fetchAllKennelMoves(limit = 100): Promise<KennelMove[]> {
  const { data, error } = await supabase.from("kennel_move_history").select("*").order("moved_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []) as KennelMove[];
}

// ── IDEXX VetConnect PLUS Config (stored in shelter_config id=6) ──────────────

export async function fetchIdexxEnabled(): Promise<boolean> {
  try {
    const { data } = await supabase.from("shelter_config").select("config_data").eq("id", 6).maybeSingle();
    const cfg = data?.config_data as IdexxConfig | null;
    return !!(cfg?.practice_id);
  } catch { return false; }
}

export async function fetchIdexxConfig(): Promise<IdexxConfig> {
  const defaults: IdexxConfig = {
    agent_username: "", agent_password: "",
    vetconnect_username: "", vetconnect_password: "", account_number: "",
    auto_sync: true, use_sandbox: false, webhook_secret: "",
  };
  try {
    const { data } = await supabase.from("shelter_config").select("config_data").eq("id", 6).maybeSingle();
    // Credentials are server-only (env vars); drop anything credential-shaped a legacy row may still hold.
    return { ...defaults, ...stripIdexxSecrets((data?.config_data as Partial<IdexxConfig>) ?? {}) };
  } catch { return defaults; }
}

// Only non-secret settings are stored; credentials and the webhook secret are server env vars.
export async function saveIdexxConfig(config: IdexxConfig): Promise<void> {
  await supabase.from("shelter_config").upsert({
    id: 6, config_data: stripIdexxSecrets(config) as unknown as Record<string, unknown>, updated_at: new Date().toISOString(),
  });
}

export async function fetchIdexxOrders(): Promise<MedicalRecord[]> {
  return fetchEveryRow<MedicalRecord>((from, to) => supabase
    .from("medical_records")
    .select("*", { count: "exact" })
    .not("idexx_order_id", "is", null)
    .order("idexx_ordered_at", { ascending: false }).order("id").range(from, to));
}


// ── Court packet audit log ────────────────────────────────────────────────────
// One row per generated packet (chain of custody): who, when, which sections,
// how many pages, and why. Never per-shelter feature data in platform_audit_log.
export interface CourtPacketLogEntry {
  dispatch_call_id: string;
  generated_by: string;
  sections_included: Array<{ id: string; label: string; startPage: number; pages: number }>;
  page_count: number;
  reason?: string;
}

export async function logCourtPacket(entry: CourtPacketLogEntry): Promise<void> {
  const { error } = await supabase.from("court_packet_log").insert({ ...entry, reason: entry.reason || null });
  if (error) throw error;
}
