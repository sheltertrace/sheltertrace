"use client";
import { bg as bgColor, edge as edgeColor, fg as fgColor } from "@/lib/tone";
import { useState, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import type { Animal, MedicalRecord, Person, DispatchCall, ShelterForm, FormPreFill, Transfer, RescueGroup, DepartureReceipt, AdoptionRecord, Citation } from "@/lib/types";
import CollapsibleSection from "@/components/ui/CollapsibleSection";
import StatusBadge from "@/components/ui/StatusBadge";
import {
  STATUSES, SUB_STATUSES, BEHAVIOR_FLAGS, EUTH_DRUGS, EUTH_REASONS,
  CIRCUMSTANCE_TYPES, COAT_TYPES, EAR_TYPES, EYE_COLORS, SIZE_OPTIONS,
  ALL_BREEDS_DOG, ALL_BREEDS_CAT, ALL_COLORS,
  MEDICAL_TYPES, MEDICAL_DESC_MAP, isDiagnosticTest, TEST_RESULT_OPTIONS, DIAGNOSTIC_TEST_TYPES,
} from "@/lib/constants";
import StaffSelect from "@/components/ui/StaffSelect";
import { useKennels } from "@/app/providers";
import { errorMessage, dobToAgeEstimate, displayAge, formatDate, today, nowTime, genId, isImported, isInCareStatus } from "@/lib/utils";
import { AGENCY_NAME } from "@/lib/shelterInfo";
import AgeInput from "@/components/ui/AgeInput";
import {
  updateAnimal, addAnimalNote, addAnimalNoteOrKeep, fetchAnimalNotes, createMedical, updateMedical,
  fetchAnimalDocuments, uploadAnimalDocument, deleteAnimalDocument, fetchFormsByLinked,
  fetchTransfersByAnimal, safeJsonArray, safeJsonObject, safeArray,
  createDepartureReceipt, fetchDepartureReceiptsByAnimal, fetchAdoptionsByAnimal,
  lookupMicrochip, fetchLicensesByAnimal, fetchIdexxEnabled, toggleAnimalNotePopup,
  logKennelMove, fetchKennelMoves, type KennelMove, type AnimalDocument,
  fetchPeopleForAnimal, unlinkAnimalFromPerson, fetchEuthanasiaLog,
  fetchIntakeHistory, fetchRedemptions, fetchCallsForAnimal, fetchCitationsForAnimal, type UpdateOf,
} from "@/lib/data";
import type { AnimalPerson, AnimalIntakeHistory, Redemption, DispatchCallAnimal } from "@/lib/types";
import { printIntakeForm } from "@/lib/intakeFormPrint";
import { uploadStaffFile, signStaffFileUrl, extractStoragePath } from "@/lib/staffStorage";
import LinkPersonModal from "./LinkPersonModal";
import { IS_DEMO } from "@/lib/demo";
import { getIdexxTestCode, demoSimulateOrder, demoSimulateResult, mapIdexxResult } from "@/lib/idexx";
import { buildTestResultsSectionHTML, hasPositiveTest } from "@/lib/testResultsPrint";
import MedicationSearch from "@/components/ui/MedicationSearch";
import DragDropUpload from "@/components/ui/DragDropUpload";
import { isDepartureStatus, departureTypeLabel, buildDepartureReceiptPayload, printDepartureReceipt, reprintAdoptionReceipt } from "@/lib/departureReceipt";
import ReprintReceiptButton from "@/components/receipts/ReprintReceiptButton";
import MicrochipBadge from "@/components/ui/MicrochipBadge";
import { printTransferReceipt } from "@/components/transfers/TransferWizard";
import MedicalEditModal from "@/components/medical/MedicalEditModal";
import dynamic from "next/dynamic";
const CropPhotoModal = dynamic(() => import("./CropPhotoModal"), { ssr: false });
import GenerateFormButton from "@/components/forms/GenerateFormButton";
import ReprintFormButton from "@/components/forms/ReprintFormButton";
import { supabase } from "@/lib/supabase";
import { getCurrentUser, getCurrentUserName, getCurrentUserId } from "@/lib/auth";
import ReturnAnimalModal from "./ReturnAnimalModal";
import ReceiptPreviewModal from "./ReceiptPreviewModal";
import AdoptionFromDetailModal, { type AdoptionReceiptInfo } from "./AdoptionFromDetailModal";
import { type RedemptionReceiptInfo } from "./RedemptionWizard";
import DateInput from "@/components/ui/DateInput";
const RedemptionWizard = dynamic(() => import("./RedemptionWizard"), { ssr: false });

interface Props {
  animal: Animal;
  medical: MedicalRecord[];
  people: Person[];
  dispatchCalls: DispatchCall[];
  onUpdate: (updated: Animal) => void;
}

const DEPARTURE_STATUSES_AUTO_REMOVE = ["Adopted", "Euthanized", "Transferred", "Redeemed", "Died in Care"];
import DiedInCareModal from "./DiedInCareModal";
import DeathRecordPanel from "./DeathRecordPanel";
import { buildDeathUpdate, deathNoteText, isDeceased, type DiedInCareData } from "@/lib/deathRecord";
import HoldModal, { type HoldData } from "./HoldModal";

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="form-group">
      <label className="form-label">{label}</label>
      {children}
    </div>
  );
}

export default function AnimalDetail({ animal: initialAnimal, medical, people, dispatchCalls, onUpdate }: Props) {
  const router = useRouter();
  const { kennelLabels } = useKennels();
  const [animal, setAnimal] = useState<Animal>(initialAnimal);
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [showAdoptionModal, setShowAdoptionModal] = useState(false);
  const [showRedemptionWizard, setShowRedemptionWizard] = useState(false);
  const [showDiedInCare, setShowDiedInCare] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [showHoldModal, setShowHoldModal] = useState(false);
  const [holdDismissed, setHoldDismissed] = useState(false);
  const [notes, setNotes] = useState<Array<{id: string; text: string; type: string; date: string; time: string; popup?: boolean; created_by?: string}>>([]);
  const [popupDismissed, setPopupDismissed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [showCropModal, setShowCropModal] = useState(false);
  const [pubPhotoUploading, setPubPhotoUploading] = useState(false);
  const [chipLookupResult, setChipLookupResult] = useState<{ ownerName?: string; ownerPhone?: string; ownerEmail?: string; animalName?: string; foundInRegistry: boolean } | null>(null);
  const [chipLooking, setChipLooking] = useState(false);

  // Edit state
  const [editMode, setEditMode] = useState<string | null>(null); // section being edited
  const [editData, setEditData] = useState<Partial<Animal>>({});

  // Note form
  const [newNote, setNewNote] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [notesLoadError, setNotesLoadError] = useState("");
  const [noteType, setNoteType] = useState("General");
  const [notePopup, setNotePopup] = useState(false);

  // Medical form
  const [showAddMed, setShowAddMed] = useState(false);
  const [medType, setMedType] = useState(MEDICAL_TYPES[0]);
  const [medDesc, setMedDesc] = useState("");
  const [medDate, setMedDate] = useState(today());
  const [medVet, setMedVet] = useState("");
  const [medNextDue, setMedNextDue] = useState("");
  const [medLotNumber, setMedLotNumber] = useState("");
  const [medManufacturer, setMedManufacturer] = useState("");
  const [medRoute, setMedRoute] = useState("");
  const [medDosage, setMedDosage] = useState("");
  const [medNotes, setMedNotes] = useState("");
  const [medResult, setMedResult] = useState("");
  const [medCost, setMedCost] = useState("");
  const [medStatus, setMedStatus]       = useState("");
  const [medMedName, setMedMedName]     = useState("");   // specific drug/medication name (free text)
  const [medTestResult, setMedTestResult] = useState("Pending");
  const [medTestedBy, setMedTestedBy]   = useState("");
  const [medSaving, setMedSaving] = useState(false);
  const [medSaved, setMedSaved] = useState(false);
  const [medErr, setMedErr]     = useState("");       // visible save error
  const [medRecords, setMedRecords] = useState<MedicalRecord[]>(medical);
  const [editMedRecord, setEditMedRecord] = useState<MedicalRecord | null>(null);
  // IDEXX ordering
  const [idexxEnabled, setIdexxEnabled] = useState(false);
  const [medIdexxOrder, setMedIdexxOrder] = useState(false);
  const [medIdexxManualCode, setMedIdexxManualCode] = useState("");
  const [idexxOrdering, setIdexxOrdering] = useState(false);
  const [idexxOrderErr, setIdexxOrderErr] = useState("");
  const [expandedIdexx, setExpandedIdexx] = useState<string | null>(null);
  const [kennelMoves, setKennelMoves] = useState<KennelMove[]>([]);
  const [kennelMovesError, setKennelMovesError] = useState("");
  const [linkedPeople, setLinkedPeople] = useState<AnimalPerson[]>([]);
  const [showLinkPerson, setShowLinkPerson] = useState(false);

  // Vaccine confirmation
  const [confirmVaccine, setConfirmVaccine] = useState<{ record: MedicalRecord; action: "administered" | "declined" | "skipped" } | null>(null);
  const [confirmDate, setConfirmDate]           = useState(today());
  const [confirmVet, setConfirmVet]             = useState("");   // who administered — defaults to logged-in user
  const [confirmLot, setConfirmLot]             = useState("");
  const [confirmManufacturer, setConfirmMfr]    = useState("");
  const [confirmRoute, setConfirmRoute]         = useState("");
  const [confirmDosage, setConfirmDosage]       = useState("");
  const [confirmNotes, setConfirmNotes]         = useState("");
  const [confirmSaving, setConfirmSaving]       = useState(false);
  const [batchConfirming, setBatchConfirming]   = useState(false);

  // Euthanasia form
  const [showEuthForm, setShowEuthForm] = useState(false);
  const [euthReason, setEuthReason] = useState(EUTH_REASONS[0]);
  const [euthDrug, setEuthDrug] = useState(EUTH_DRUGS[0]);
  const [euthDose, setEuthDose] = useState("");
  const [euthUnit, setEuthUnit] = useState("ml");
  const [euthVet, setEuthVet] = useState("");
  const [euthDate, setEuthDate] = useState(today());
  const [euthApproved, setEuthApproved] = useState(false);
  const [euthAuthorizedBy, setEuthAuthorizedBy] = useState("");
  const [euthWitness, setEuthWitness] = useState("");
  const [euthNotes, setEuthNotes] = useState("");
  const [euthOtherReason, setEuthOtherReason] = useState("");

  // Documents
  const [docs, setDocs] = useState<AnimalDocument[]>([]);
  const [showDocUpload, setShowDocUpload] = useState(false);
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docCategory, setDocCategory] = useState("General");
  const [docNotes, setDocNotes] = useState("");
  const [docUploading, setDocUploading] = useState(false);

  // Forms
  const [animalForms, setAnimalForms] = useState<ShelterForm[]>([]);

  // Transfer history
  const [animalTransfers, setAnimalTransfers] = useState<Transfer[]>([]);

  // Departure receipts
  const [departureReceipts, setDepartureReceipts] = useState<DepartureReceipt[]>([]);
  const [pendingReceipt, setPendingReceipt] = useState<DepartureReceipt | null>(null);
  const [viewingReceipt, setViewingReceipt] = useState<DepartureReceipt | null>(null);
  // True only when viewingReceipt was opened straight from the "just created"
  // popup, before it's ever been printed — printing from there is still the
  // original issuance, not a reprint. Any other entry point (the Receipts &
  // Departure Records history, the Adoption Records row) is always a reprint.
  const [viewingReceiptIsFresh, setViewingReceiptIsFresh] = useState(false);
  const [adoptionRecords, setAdoptionRecords] = useState<AdoptionRecord[]>([]);
  const [animalLicenses, setAnimalLicenses]   = useState<import("@/lib/types").PetLicense[]>([]);

  // Return-to-shelter intake history
  const [intakeHistory, setIntakeHistory] = useState<AnimalIntakeHistory[]>([]);
  const [redemptions, setRedemptions] = useState<Redemption[]>([]);

  // Dispatch calls this animal has been linked to
  const [animalCalls, setAnimalCalls] = useState<DispatchCallAnimal[]>([]);
  const [animalCitations, setAnimalCitations] = useState<Citation[]>([]);

  // People attachment
  const [showAttachPerson, setShowAttachPerson] = useState(false);
  const [personSearch, setPersonSearch] = useState("");

  // Kennel move
  const [showKennelMove, setShowKennelMove] = useState(false);
  const [newKennel, setNewKennel] = useState("");

  useEffect(() => {
    setNotesLoadError("");
    fetchAnimalNotes(animal.id)
      .then((n) => setNotes(n as typeof notes))
      .catch((e) => setNotesLoadError(errorMessage(e)));
    fetchAnimalDocuments(animal.id).then(setDocs);
    fetchFormsByLinked({ animalId: animal.id }).then(setAnimalForms);
    fetchTransfersByAnimal(animal.id).then(setAnimalTransfers);
    fetchDepartureReceiptsByAnimal(animal.id).then(setDepartureReceipts);
    fetchAdoptionsByAnimal(animal.id).then(setAdoptionRecords);
    fetchLicensesByAnimal(animal.id).then(setAnimalLicenses);
    fetchIdexxEnabled().then(setIdexxEnabled).catch(() => {});
    fetchPeopleForAnimal(animal.id).then(setLinkedPeople).catch(() => {});
    fetchIntakeHistory(animal.id).then(setIntakeHistory).catch(() => {});
    fetchRedemptions(animal.id).then(setRedemptions).catch(() => {});
    fetchCallsForAnimal(animal.id).then(setAnimalCalls).catch(() => {});
    fetchCitationsForAnimal(animal.id).then(setAnimalCitations).catch(() => {});
  }, [animal.id]);

  // Realtime subscription — auto-refresh medical records when IDEXX updates them
  useEffect(() => {
    const channel = supabase
      .channel(`idexx-results-${animal.id}`)
      .on("postgres_changes", {
        event:  "UPDATE",
        schema: "public",
        table:  "medical_records",
        filter: `animal_id=eq.${animal.id}`,
      }, (payload: { new: Record<string, unknown> }) => {
        const updated = payload.new as unknown as MedicalRecord;
        if (updated.idexx_status === "Resulted") {
          setMedRecords((prev) => prev.map((r) => r.id === updated.id ? { ...r, ...updated } : r));
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [animal.id]);

  const loadKennelMoves = useCallback(() => {
    fetchKennelMoves(animal.id)
      .then((m) => { setKennelMoves(m); setKennelMovesError(""); })
      .catch((e) => setKennelMovesError(errorMessage(e)));
  }, [animal.id]);
  // Also after an adoption or return, whose modals write their own history row.
  useEffect(() => { loadKennelMoves(); }, [loadKennelMoves, animal.kennel]);

  // After a kennel change has saved. A missing history row is reported, not fatal.
  const recordKennelMove = useCallback(async (to: string | null | undefined) => {
    if ((to || "") === (animal.kennel || "")) return;
    try {
      await logKennelMove({
        animal_id: animal.id,
        animal_name: animal.name,
        from_kennel: animal.kennel || "Unassigned",
        to_kennel: to || "Unassigned",
        moved_by: getCurrentUserName(),
        moved_by_id: getCurrentUserId() || undefined,
      });
      loadKennelMoves();
    } catch (e) {
      setSaveError(`The kennel change was saved, but it was NOT added to the kennel history: ${errorMessage(e)}`);
    }
  }, [animal.id, animal.name, loadKennelMoves, animal.kennel]);

  const save = useCallback(async (
    updates: UpdateOf<Animal>,
    receiptOpts?: {
      person?: Person | null;
      personName?: string;
      fees?: Array<{ item: string; amount: number }>;
      totalFees?: number;
      paymentMethod?: string;
      conditions?: string;
      notes?: string;
      officerName?: string;
    }
  ) => {
    setSaving(true);
    setSaveError("");
    updates = { ...updates, updated_by: getCurrentUserName() };
    if (updates.status && DEPARTURE_STATUSES_AUTO_REMOVE.includes(updates.status) && updates.status !== animal.status) {
      updates = { ...updates, show_on_website: false };
    }
    try {
      const updated = await updateAnimal(animal.id, updates);
      setAnimal(updated);
      onUpdate(updated);
      if (updates.kennel !== undefined) await recordKennelMove(updated.kennel);

      // Auto-generate departure receipt when status changes to a departure status
      if (updates.status && isDepartureStatus(updates.status) && updates.status !== animal.status) {
        const currentUser = getCurrentUser();
        const officerName = receiptOpts?.officerName
          || (currentUser ? `${currentUser.firstName || currentUser.first_name || ""} ${currentUser.lastName || currentUser.last_name || ""}`.trim() || currentUser.username : "");
        try {
          const payload = buildDepartureReceiptPayload(updated, {
            departureType: departureTypeLabel(updates.status),
            ...(receiptOpts || {}),
            officerName,
            officerId: currentUser?.id,
          });
          const receipt = await createDepartureReceipt(payload);
          setDepartureReceipts((prev) => [receipt, ...prev]);
          setPendingReceipt(receipt);
        } catch (receiptErr) {
          console.error("[DepartureReceipt] failed to create:", receiptErr);
          // Non-blocking — animal status already saved
        }
      }
    } catch (e: unknown) {
      const err = e as { message?: string; details?: string; hint?: string; code?: string };
      setSaveError(`Change NOT saved: ${errorMessage(e)}`);
      console.error("[AnimalDetail save] error:", err?.message, "| code:", err?.code, "| details:", err?.details, "| hint:", err?.hint, "| raw:", JSON.stringify(e), e);
    } finally { setSaving(false); }
  }, [animal.id, animal.status, onUpdate, recordKennelMove]);

  const handlePhotoUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoUploading(true);
    try {
      const path = `${animal.id}/${Date.now()}-${file.name}`;
      const result = await uploadStaffFile("animal-photos", path, file, { upsert: true });
      if (!result.ok) throw new Error(result.error);
      const { data: urlData } = supabase.storage.from("animal-photos").getPublicUrl(path);
      await save({ photo_url: urlData.publicUrl });
    } catch {
      // Fallback to base64 preview for now
      const reader = new FileReader();
      reader.onload = (ev) => { save({ photo_url: ev.target?.result as string }); };
      reader.readAsDataURL(file);
    } finally { setPhotoUploading(false); e.target.value = ""; }
  }, [animal.id, save]);

  const handleProfilePhotoDrop = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setPhotoUploading(true);
    try {
      const path = `${animal.id}/${Date.now()}-${file.name}`;
      const result = await uploadStaffFile("animal-photos", path, file, { upsert: true });
      if (!result.ok) throw new Error(result.error);
      const { data: urlData } = supabase.storage.from("animal-photos").getPublicUrl(path);
      await save({ photo_url: urlData.publicUrl });
    } catch {
      const reader = new FileReader();
      reader.onload = (ev) => { save({ photo_url: ev.target?.result as string }); };
      reader.readAsDataURL(file);
    } finally { setPhotoUploading(false); }
  }, [animal.id, save]);

  const handleGalleryPhotoDrop = useCallback(async (files: File[]) => {
    for (const file of files) {
      setPubPhotoUploading(true);
      try {
        const path = `public/${animal.id}/${Date.now()}-${file.name}`;
        const result = await uploadStaffFile("animal-photos", path, file, { upsert: true });
        if (!result.ok) throw new Error(result.error);
        const { data: urlData } = supabase.storage.from("animal-photos").getPublicUrl(path);
        const newUrl = urlData.publicUrl;
        const existing = safeArray(animal.photo_urls);
        const newPhotos = [...existing, newUrl];
        await save({
          photo_urls: newPhotos,
          featured_photo_url: animal.featured_photo_url || newUrl,
        });
      } catch (err) {
        console.error("[GalleryDrop] upload failed:", err);
      } finally { setPubPhotoUploading(false); }
    }
  }, [animal.id, animal.photo_urls, animal.featured_photo_url, save]);

  const handlePublicPhotoUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPubPhotoUploading(true);
    try {
      const path = `public/${animal.id}/${Date.now()}-${file.name}`;
      const result = await uploadStaffFile("animal-photos", path, file, { upsert: true });
      if (!result.ok) throw new Error(result.error);
      const { data: urlData } = supabase.storage.from("animal-photos").getPublicUrl(path);
      const newUrl = urlData.publicUrl;
      const existing = safeArray(animal.photo_urls);
      const newPhotos = [...existing, newUrl];
      await save({
        photo_urls: newPhotos,
        featured_photo_url: animal.featured_photo_url || newUrl,
      });
    } catch (err) {
      console.error("[PublicPhoto] upload failed:", err);
    } finally { setPubPhotoUploading(false); e.target.value = ""; }
  }, [animal.id, animal.photo_urls, animal.featured_photo_url, save]);

  const handleChipLookup = useCallback(async (chip: string) => {
    if (!chip.trim()) return;
    setChipLooking(true);
    setChipLookupResult(null);
    try {
      const result = await lookupMicrochip(chip.trim());
      if (result.registration) {
        setChipLookupResult({
          ownerName: result.registration.owner_name,
          ownerPhone: result.registration.owner_phone,
          ownerEmail: result.registration.owner_email,
          animalName: result.registration.animal_name,
          foundInRegistry: true,
        });
      } else if (result.animal) {
        setChipLookupResult({
          animalName: result.animal.name,
          foundInRegistry: false,
        });
      } else {
        setChipLookupResult({ foundInRegistry: false });
      }
    } catch { setChipLookupResult(null); }
    finally { setChipLooking(false); }
    // National databases opened via the Search page (iframes blocked by X-Frame-Options)
    // Navigate to the dedicated microchip lookup with the chip pre-filled
  }, []);

  const toggleFlag = useCallback((flagId: string) => {
    const flags = { ...(animal.behavior_flags || {}) };
    flags[flagId] = !flags[flagId];
    save({ behavior_flags: flags });
  }, [animal.behavior_flags, save]);

  const handleAddNote = async () => {
    const text = newNote.trim();
    if (!text || noteSaving) return;
    setNoteSaving(true);
    setNoteError("");
    try {
      const saved = await addAnimalNote(animal.id, text, noteType, notePopup);
      setNotes((prev) => [saved, ...prev]);
      setNewNote("");
      setNotePopup(false);
    } catch (e) {
      // Keep the typed text so it can be retried.
      setNoteError(`Note NOT saved: ${errorMessage(e)}. Your text is still here; try again.`);
    } finally { setNoteSaving(false); }
  };

  const handleToggleNotePopup = async (noteId: string, currentPopup: boolean) => {
    const newVal = !currentPopup;
    setNoteError("");
    try {
      await toggleAnimalNotePopup(noteId, newVal);
      setNotes((prev) => prev.map((n) => n.id === noteId ? { ...n, popup: newVal } : n));
    } catch (e) {
      setNoteError(`Popup alert NOT changed: ${errorMessage(e)}`);
    }
  };

  const popupNotes = notes.filter((n) => n.popup);
  const sortedNotes = [...notes].sort((a, b) => {
    if (a.popup && !b.popup) return -1;
    if (!a.popup && b.popup) return 1;
    return 0;
  });

  const handleAddMedical = async () => {
    setMedSaving(true);
    setMedErr("");
    setIdexxOrderErr("");
    const isDiag = isDiagnosticTest(medType);
    const payload = {
      animal_id:    animal.id,
      animal_name:  animal.name,
      type:         medType,
      description:  medMedName.trim() || medDesc || medType,  // specific drug name > category > type
      date:         medDate,
      vet:          medVet || undefined,
      next_due:     medNextDue || undefined,
      lot_number:   medLotNumber || undefined,
      manufacturer: medManufacturer || undefined,
      route:        medRoute || undefined,
      dosage:       medDosage || undefined,
      notes:        medNotes || undefined,
      result:       medResult || undefined,
      cost:         medCost !== "" ? parseFloat(medCost) : null,
      status:       medStatus || undefined,
      test_result:  isDiag ? medTestResult : undefined,
      tested_by:    (isDiag && medTestedBy) ? medTestedBy : undefined,
    };
    console.log("[MedSave] Saving medical record:", JSON.stringify(payload, null, 2));
    let savedRec: MedicalRecord | null = null;
    try {
      const rec = await createMedical(payload);
      console.log("[MedSave] Saved successfully, id:", rec.id);
      savedRec = rec;
      setMedRecords((prev) => [rec, ...prev]);
      setMedSaved(true);
      setTimeout(() => {
        setShowAddMed(false);
        setMedSaved(false);
        setMedIdexxOrder(false);
        setMedIdexxManualCode("");
        setMedDesc(""); setMedMedName(""); setMedNextDue(""); setMedLotNumber(""); setMedManufacturer("");
        setMedRoute(""); setMedDosage(""); setMedNotes(""); setMedResult(""); setMedCost(""); setMedStatus("");
        setMedTestResult("Pending"); setMedTestedBy("");
      }, 800);
    } catch (err: unknown) {
      const e = err as { message?: string; hint?: string; code?: string; details?: string };
      const detail = [e.message, e.hint, e.details].filter(Boolean).join(" — ");
      console.error("[MedSave] Save failed:", e.code, detail);
      if (e.code === "42703") {
        setMedErr(`Column missing: ${detail}. Run the diagnostic tests migration (add_diagnostic_tests.sql) in Supabase.`);
      } else {
        setMedErr(`Save failed: ${detail || "Unknown error"}`);
      }
    } finally {
      setMedSaving(false);
    }

    // ── IDEXX ordering (non-blocking — local save already done) ───────────────
    if (savedRec && isDiag && medIdexxOrder && (idexxEnabled || IS_DEMO)) {
      setIdexxOrdering(true);
      const testCode = getIdexxTestCode(medType) || medIdexxManualCode.trim();
      if (!testCode) {
        setIdexxOrderErr("Enter an IDEXX test code to order via IDEXX.");
        setIdexxOrdering(false);
        return;
      }
      try {
        if (IS_DEMO) {
          // Simulate order immediately; result arrives after 30s
          const order = demoSimulateOrder(savedRec.id);
          await supabase.from("medical_records").update({
            idexx_order_id:         order.order_id,
            idexx_accession_number: order.accession_number,
            idexx_status:           "Pending",
            idexx_ordered_at:       new Date().toISOString(),
          }).eq("id", savedRec.id);
          setMedRecords((prev) => prev.map((r) => r.id === savedRec!.id
            ? { ...r, idexx_order_id: order.order_id, idexx_accession_number: order.accession_number, idexx_status: "Pending", idexx_ordered_at: new Date().toISOString() }
            : r));
          // Simulate result after 30 seconds
          setTimeout(async () => {
            const result = demoSimulateResult(order.accession_number);
            const mapped = mapIdexxResult(result.result);
            await supabase.from("medical_records").update({
              test_result:       mapped,
              idexx_status:      "Resulted",
              idexx_result_data: result.result_data,
              idexx_resulted_at: result.resulted_at,
              status:            "Administered",
              updated_at:        new Date().toISOString(),
            }).eq("id", savedRec!.id);
            setMedRecords((prev) => prev.map((r) => r.id === savedRec!.id
              ? { ...r, test_result: mapped, idexx_status: "Resulted", idexx_result_data: result.result_data, idexx_resulted_at: result.resulted_at, status: "Administered" }
              : r));
          }, 30_000);
        } else {
          const currentUser = typeof window !== "undefined"
            ? JSON.parse(sessionStorage.getItem("shelter_user") || "{}") as { firstName?: string; lastName?: string }
            : {};
          const staffName = [currentUser.firstName, currentUser.lastName].filter(Boolean).join(" ") || "Staff";
          const res = await fetch("/api/idexx/order", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              medical_record_id: savedRec.id,
              test_code: testCode,
              requesting_staff: staffName,
              animal: {
                name:    animal.name,
                species: animal.species,
                breed:   animal.breed || "Unknown",
                age:     animal.age || "0",
                sex:     animal.sex || "Unknown",
              },
            }),
          });
          const data = await res.json() as { order_id?: string; accession_number?: string; error?: string };
          if (!res.ok || data.error) throw new Error(data.error || "Order failed");
          setMedRecords((prev) => prev.map((r) => r.id === savedRec!.id
            ? { ...r, idexx_order_id: data.order_id, idexx_accession_number: data.accession_number, idexx_status: "Pending" }
            : r));
        }
      } catch (err: unknown) {
        const e = err as Error;
        setIdexxOrderErr(`IDEXX order failed: ${e.message}. Record saved locally — enter results manually.`);
      } finally {
        setIdexxOrdering(false);
      }
    }
  };

  const openConfirm = (record: MedicalRecord, action: "administered" | "declined" | "skipped") => {
    setConfirmVaccine({ record, action });
    setConfirmDate(record.date && action !== "administered" ? record.date : today()); // default to today only for new administration
    // Default vet to whoever gave the original vaccine, otherwise to current logged-in user
    const currentUser = getCurrentUser();
    const defaultVet = record.vet || (currentUser ? `${currentUser.firstName} ${currentUser.lastName}`.trim() : "");
    setConfirmVet(defaultVet);
    setConfirmLot(""); setConfirmMfr(""); setConfirmRoute(""); setConfirmDosage(""); setConfirmNotes("");
  };

  const handleConfirmVaccine = async () => {
    if (!confirmVaccine) return;
    const { record, action } = confirmVaccine;
    const currentUser = getCurrentUser();
    const staffName = currentUser ? `${currentUser.firstName} ${currentUser.lastName}`.trim() : "Staff";
    setConfirmSaving(true);
    try {
      const updates: Partial<MedicalRecord> = {
        status: action === "administered" ? "Administered" : action === "declined" ? "Declined" : "Skipped",
        updated_by: staffName,
        updated_at: new Date().toISOString(),
        ...(action === "administered" ? {
          date: confirmDate,
          vet: confirmVet || staffName,  // use selected vet; fall back to logged-in user
          lot_number: confirmLot || undefined,
          manufacturer: confirmManufacturer || undefined,
          route: confirmRoute || undefined,
          dosage: confirmDosage || undefined,
          notes: confirmNotes || undefined,
        } : {
          notes: confirmNotes || undefined,
        }),
      };
      const updated = await updateMedical(record.id, updates);
      setMedRecords((prev) => prev.map((m) => m.id === updated.id ? updated : m));
      setConfirmVaccine(null);
    } finally { setConfirmSaving(false); }
  };

  const handleBatchConfirmAll = async () => {
    const scheduled = animalMed.filter((m) => !m.status || m.status === "Scheduled" || m.status === "Pending");
    if (!scheduled.length) return;
    const staffName = (() => { const u = getCurrentUser(); return u ? `${u.firstName} ${u.lastName}`.trim() : "Staff"; })();
    setBatchConfirming(true);
    try {
      const now = new Date().toISOString();
      await Promise.all(scheduled.map((m) =>
        updateMedical(m.id, { status: "Administered", vet: staffName, date: today(), updated_by: staffName, updated_at: now })
      ));
      setMedRecords((prev) => prev.map((m) =>
        m.animal_id === animal.id && m.status === "Scheduled"
          ? { ...m, status: "Administered", vet: staffName, date: today() }
          : m
      ));
    } finally { setBatchConfirming(false); }
  };

  const handleEuthanize = async () => {
    if (!euthApproved) return;
    if (euthReason === "Other" && !euthOtherReason.trim()) return;
    const displayReason = euthReason === "Other" ? `Other — ${euthOtherReason.trim()}` : euthReason;
    const euthRecord = {
      date: euthDate, drug: euthDrug, reason: displayReason,
      dosage: `${euthDose} ${euthUnit}`, performed_by: euthVet,
      witness: euthWitness, authorized_by: euthAuthorizedBy, notes: euthNotes,
    };
    await save({ status: "Euthanized", euthanasia: euthRecord }, {
      officerName: euthVet,
      notes: `Reason: ${displayReason}. Drug: ${euthDrug} ${euthDose} ${euthUnit}. Witness: ${euthWitness}.${euthNotes ? " " + euthNotes : ""}`,
    });
    setShowEuthForm(false);
  };

  const handleKennelMove = async () => {
    if (!newKennel) return;
    await save({ kennel: newKennel === "Unassigned" ? null : newKennel });
    setShowKennelMove(false);
  };

  const handleUploadDoc = async () => {
    if (!docFile) return;
    setDocUploading(true);
    try {
      const user = getCurrentUser();
      const doc = await uploadAnimalDocument(
        animal.id, animal.name || "", docFile, docCategory, docNotes,
        user ? `${user.firstName} ${user.lastName}` : "Staff",
      );
      setDocs((prev) => [doc, ...prev]);
      setShowDocUpload(false);
      setDocFile(null); setDocNotes(""); setDocCategory("General");
    } catch (e: unknown) {
      alert(`Upload failed: ${(e as { message?: string })?.message || "Unknown error"}`);
    } finally { setDocUploading(false); }
  };

  const handleDeleteDoc = async (doc: AnimalDocument) => {
    if (!confirm(`Delete "${doc.file_name}"?`)) return;
    await deleteAnimalDocument(doc);
    setDocs((prev) => prev.filter((d) => d.id !== doc.id));
  };

  const daysInCare = Math.round(Math.abs(Date.now() - new Date(animal.intake_date).getTime()) / 86400000);
  const animalMed = medRecords.filter((m) => m.animal_id === animal.id).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  const flags = animal.behavior_flags || {};

  const handlePrintIntakeForm = async () => {
    const ownerPerson = linkedPeople.find((lp) => lp.role === "Previous Owner")?.person || null;
    const finderPerson = linkedPeople.find((lp) => lp.role === "Finder")?.person || null;
    const needsEuthanasiaLog = animal.status === "Euthanized" || animal.status === "Died in Care";
    const euthanasiaLogs = needsEuthanasiaLog ? await fetchEuthanasiaLog({ animalId: animal.id }) : [];
    printIntakeForm(animal, { ownerPerson, finderPerson, euthanasiaLogs });
  };

  const printKennelCard = () => {
    const w = window.open("", "_blank", "width=820,height=1060");
    if (!w) return;
    const kennel = animal.kennel || "—";
    const todayStr = new Date().toISOString().split("T")[0];
    const activeFlags = BEHAVIOR_FLAGS.filter((f) => (animal.behavior_flags || {})[f.id as string]);
    const overdue = animalMed.filter((m) => m.next_due && m.next_due < todayStr);
    const upcoming = animalMed.filter((m) => m.next_due && m.next_due >= todayStr);
    const completed = animalMed.filter((m) => !m.next_due);
    const daysInCare = animal.intake_date ? Math.floor((Date.now() - new Date(animal.intake_date).getTime()) / 86400000) : 0;
    const age = displayAge(animal.age);
    const speciesIcon = animal.species === "Dog" ? "🐕" : animal.species === "Cat" ? "🐈" : "🐾";
    const fld = (label: string, value: string) =>
      `<div style="margin-bottom:7px;"><div style="font-size:9px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:0.4px;">${label}</div><div style="font-size:12px;font-weight:600;color:#0f172a;margin-top:1px;">${value || "—"}</div></div>`;
    const medRow = (m: MedicalRecord) =>
      `<tr><td style="padding:3px 6px;border:1px solid #e2e8f0;font-size:10px;">${m.type}</td><td style="padding:3px 6px;border:1px solid #e2e8f0;font-size:10px;">${m.description}</td><td style="padding:3px 6px;border:1px solid #e2e8f0;font-size:10px;">${m.next_due || m.date || "—"}</td><td style="padding:3px 6px;border:1px solid #e2e8f0;font-size:10px;">${m.vet || "—"}</td></tr>`;
    const statusColor = ({ Available: "#15803d", "Medical Hold": "#b45309", Quarantine: "#dc2626" } as Record<string, string>)[animal.status] || "#475569";
    w.document.write(`<html><head><title>Kennel Card — ${animal.name}</title>
    <style>*{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;color-adjust:exact!important;box-sizing:border-box;margin:0;padding:0;}body{background:#fff;font-family:Arial,Helvetica,sans-serif;}@media print{@page{size:letter;margin:0}}</style>
    </head><body>
    <div style="width:7.5in;padding:0.2in;">
      <div style="background:#0f2942;color:#fff;padding:10px 16px;border-radius:6px 6px 0 0;display:flex;justify-content:space-between;align-items:center;">
        <div><div style="font-size:15px;font-weight:800;">${AGENCY_NAME.toUpperCase()}</div><div style="font-size:10px;color:#93c5fd;margin-top:2px;">ShelterTrace · Shelter Data Systems</div></div>
        <div style="background:#1a8a8a;padding:6px 18px;border-radius:5px;text-align:center;"><div style="font-size:9px;color:#99f6e4;font-weight:700;text-transform:uppercase;">Kennel</div><div style="font-size:24px;font-weight:900;">${kennel}</div></div>
      </div>
      ${animal.is_dangerous ? `<div style="background:#fee2e2;border:2px solid #dc2626;padding:5px 10px;font-size:11px;font-weight:700;color:#dc2626;">🚨 DANGEROUS ANIMAL — HANDLE WITH EXTREME CAUTION</div>` : ""}
      ${animal.is_cruelty_case ? `<div style="background:#fef3c7;border:2px solid #f59e0b;padding:5px 10px;font-size:11px;font-weight:700;color:#b45309;">⚠️ CRUELTY CASE — EVIDENCE HOLD — DO NOT RELEASE WITHOUT AUTHORIZATION</div>` : ""}
      ${hasPositiveTest(animalMed) ? `<div style="background:#fee2e2;border:2px solid #dc2626;padding:5px 10px;font-size:11px;font-weight:700;color:#dc2626;print-color-adjust:exact;-webkit-print-color-adjust:exact;">⚠️ POSITIVE TEST — USE CAUTION — See test results below</div>` : ""}
      ${popupNotes.length > 0 ? `<div style="background:#fef3c7;border:2px solid #f59e0b;padding:5px 10px;font-size:11px;font-weight:700;color:#b45309;print-color-adjust:exact;-webkit-print-color-adjust:exact;">⚠️ SEE NOTES — ${popupNotes.length} important note${popupNotes.length > 1 ? "s" : ""} flagged for this animal</div>` : ""}
      <div style="border:2px solid #0f2942;border-top:none;border-radius:0 0 6px 6px;padding:14px;margin-bottom:10px;">
        <div style="display:flex;gap:16px;align-items:flex-start;">
          <div style="flex-shrink:0;width:200px;">
            ${animal.photo_url ? `<img src="${animal.photo_url}" style="width:200px;height:200px;object-fit:cover;border-radius:6px;border:2px solid #e2e8f0;display:block;" />` : `<div style="width:200px;height:200px;border-radius:6px;border:2px dashed #cbd5e1;background:#f1f5f9;display:flex;align-items:center;justify-content:center;font-size:72px;">${speciesIcon}</div>`}
            <div style="margin-top:8px;text-align:center;padding-bottom:8px;border-bottom:1px solid #e2e8f0;">
              <div style="font-size:20px;font-weight:800;color:#0f2942;">${animal.name}</div>
              <div style="font-family:monospace;font-size:11px;color:#64748b;background:#f1f5f9;padding:2px 8px;border-radius:4px;display:inline-block;margin-top:3px;">${animal.id}</div>
            </div>
            <div style="margin-top:8px;padding:7px;background:#f0f9ff;border:1px solid ${statusColor}40;border-radius:5px;text-align:center;">
              <div style="font-size:9px;color:#64748b;font-weight:700;text-transform:uppercase;">Status</div>
              <div style="font-size:14px;font-weight:800;color:${statusColor};">${animal.status}${animal.sub_status ? ` · ${animal.sub_status}` : ""}</div>
              <div style="font-size:10px;color:#64748b;margin-top:3px;">${daysInCare} days in care</div>
            </div>
            ${animal.microchip ? `<div style="margin-top:6px;padding:4px 6px;background:#eff6ff;border-radius:4px;font-size:10px;color:#1d4ed8;text-align:center;">🔬 Chip: <strong>${animal.microchip}</strong></div>` : ""}
            ${animal.rabies_tag ? `<div style="margin-top:4px;padding:4px 6px;background:#f5f3ff;border-radius:4px;font-size:10px;color:#6d28d9;text-align:center;">💉 Rabies: <strong>${animal.rabies_tag}</strong></div>` : ""}
          </div>
          <div style="flex:1;display:grid;grid-template-columns:1fr 1fr;gap:0 20px;">
            ${fld("Species", animal.species || "")}${fld("Breed", animal.breed || "")}
            ${fld("Sex", animal.sex || "")}${fld("Age", age)}
            ${fld("Weight", animal.weight || "")}${fld("Size", animal.size || "")}
            ${fld("Primary Color", animal.color || "")}${fld("Secondary Color", animal.secondary_color || "")}
            ${fld("Coat Type", animal.coat_type || "")}${fld("Fixed", animal.fixed ? "Yes" : "No")}
            ${fld("Intake Date", animal.intake_date || "")}${fld("Intake Type", animal.intake_type || "")}
            ${animal.markings ? `<div style="grid-column:1/-1;margin-bottom:7px;"><div style="font-size:9px;font-weight:700;color:#64748b;text-transform:uppercase;">Markings</div><div style="font-size:11px;color:#0f172a;margin-top:2px;font-style:italic;">${animal.markings}</div></div>` : ""}
            ${activeFlags.length > 0 ? `<div style="grid-column:1/-1;"><div style="font-size:9px;font-weight:700;color:#64748b;text-transform:uppercase;margin-bottom:4px;">Behavior Flags</div><div style="display:flex;flex-wrap:wrap;gap:4px;">${activeFlags.map((f) => `<span style="padding:3px 8px;border-radius:12px;font-size:10px;font-weight:700;background:${f.color}18;color:${f.color};border:1px solid ${f.color}50;">${f.icon} ${f.label}</span>`).join("")}</div></div>` : ""}
          </div>
        </div>
      </div>
      ${buildTestResultsSectionHTML(animalMed)}
      <div style="border:1.5px solid #e2e8f0;border-radius:6px;overflow:hidden;">
        <div style="background:#1e3a5f;color:#fff;padding:7px 14px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;">Medical Summary · ${animalMed.length} record${animalMed.length !== 1 ? "s" : ""} on file</div>
        <div style="padding:10px 12px;">
          ${animalMed.length === 0 ? `<div style="color:#94a3b8;font-style:italic;font-size:11px;">No medical records on file</div>` : `
          ${overdue.length > 0 ? `<div style="font-size:10px;font-weight:800;color:#dc2626;margin-bottom:4px;">⚠ Overdue (${overdue.length})</div><table style="width:100%;border-collapse:collapse;margin-bottom:8px;"><thead><tr style="background:#fee2e2;"><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #fca5a5;color:#991b1b;">Type</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #fca5a5;color:#991b1b;">Description</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #fca5a5;color:#991b1b;">Due</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #fca5a5;color:#991b1b;">Vet</th></tr></thead><tbody>${overdue.map(medRow).join("")}</tbody></table>` : ""}
          ${upcoming.length > 0 ? `<div style="font-size:10px;font-weight:800;color:#0369a1;margin-bottom:4px;">Upcoming (${upcoming.length})</div><table style="width:100%;border-collapse:collapse;margin-bottom:8px;"><thead><tr style="background:#e0f2fe;"><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #bae6fd;color:#0369a1;">Type</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #bae6fd;color:#0369a1;">Description</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #bae6fd;color:#0369a1;">Due</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #bae6fd;color:#0369a1;">Vet</th></tr></thead><tbody>${upcoming.map(medRow).join("")}</tbody></table>` : ""}
          ${completed.length > 0 ? `<div style="font-size:10px;font-weight:800;color:#15803d;margin-bottom:4px;">Completed (${completed.length})</div><table style="width:100%;border-collapse:collapse;"><thead><tr style="background:#dcfce7;"><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #86efac;color:#15803d;">Type</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #86efac;color:#15803d;">Description</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #86efac;color:#15803d;">Date</th><th style="padding:3px 6px;text-align:left;font-size:10px;border:1px solid #86efac;color:#15803d;">Vet</th></tr></thead><tbody>${completed.map(medRow).join("")}</tbody></table>` : ""}`}
        </div>
      </div>
      <div style="margin-top:6px;display:flex;justify-content:space-between;font-size:9px;color:#94a3b8;"><span>Printed ${new Date().toLocaleString()}</span><span>ShelterTrace v1.0 · Shelter Data Systems · © ${new Date().getFullYear()}</span></div>
    </div>
    <script>window.onload=()=>window.print()</script>
    </body></html>`);
    w.document.close();
  };

  return (
    <div className="animal-detail">
      {notesLoadError && (
        <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "2px solid var(--d-danger-edge, #dc2626)", borderRadius: 8, padding: "10px 16px", marginBottom: 14, fontSize: 13, fontWeight: 700, color: "var(--d-danger-fg, #7f1d1d)" }}>
          Notes could not be loaded, so safety alerts may be missing. Reload before handling this animal. ({notesLoadError})
        </div>
      )}
      {/* Popup alert modal for flagged notes */}
      {popupNotes.length > 0 && !popupDismissed && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "var(--d-surface, #fff)", borderRadius: 12, maxWidth: 560, width: "100%", maxHeight: "90vh", overflow: "auto", boxShadow: "0 20px 60px rgba(0,0,0,0.3)" }}>
            <div style={{ background: "var(--d-danger-fill, #dc2626)", color: "#fff", padding: "14px 20px", borderRadius: "12px 12px 0 0", display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 22 }}>⚠️</span>
              <div>
                <div style={{ fontSize: 16, fontWeight: 800 }}>Alert — Important Note{popupNotes.length > 1 ? "s" : ""}</div>
                <div style={{ fontSize: 12, opacity: 0.9 }}>{animal.name} ({animal.id})</div>
              </div>
            </div>
            <div style={{ padding: "16px 20px" }}>
              {popupNotes.map((n, i) => (
                <div key={n.id} style={{ padding: "12px 14px", background: i % 2 === 0 ? "var(--d-danger-bg, #fef2f2)" : "var(--d-warning-bg, #fffbeb)", border: "1px solid var(--d-danger-edge, #fca5a5)", borderRadius: 8, marginBottom: i < popupNotes.length - 1 ? 10 : 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "var(--d-text, #0f172a)", lineHeight: 1.5, marginBottom: 6 }}>{n.text}</div>
                  <div style={{ fontSize: 11, color: "var(--d-text-muted, #64748b)" }}>
                    <span className="badge" style={{ background: "var(--d-surface-alt, #f1f5f9)", color: "var(--d-text-secondary, #475569)", marginRight: 6 }}>{n.type}</span>
                    {n.date} {n.time}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ padding: "12px 20px 16px", borderTop: "1px solid var(--d-border, #e5e7eb)", textAlign: "center" }}>
              <button
                className="btn btn-primary"
                onClick={() => setPopupDismissed(true)}
                style={{ background: "var(--d-danger-fill, #dc2626)", borderColor: "var(--d-danger-edge, #dc2626)", padding: "10px 32px", fontSize: 14, fontWeight: 700 }}
              >
                Acknowledge &amp; Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hold banner */}
      {animal.status === "Hold" && animal.hold_type && (
        <div style={{ background: "var(--d-info-bg, #eff6ff)", border: "1px solid var(--d-info-edge, #93c5fd)", borderRadius: 8, padding: "10px 16px", marginBottom: 14, fontSize: 13, color: "var(--d-info-fg, #1d4ed8)", display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 18 }}>🔒</span>
          <div style={{ flex: 1 }}>
            <strong>{animal.hold_type}</strong>
            {animal.hold_start_date && <span> — since {animal.hold_start_date}</span>}
            {animal.hold_end_date && <span> until {animal.hold_end_date}</span>}
            {!!(animal.hold_adopter_info && (animal.hold_adopter_info as Record<string,unknown>).first_name) && (
              <span> · Adopter: <strong>{String((animal.hold_adopter_info as Record<string,unknown>).first_name)} {String((animal.hold_adopter_info as Record<string,unknown>).last_name)}</strong></span>
            )}
          </div>
        </div>
      )}

      {saveError && (
        <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "2px solid var(--d-danger-edge, #dc2626)", borderRadius: 8, padding: "10px 16px", marginBottom: 14, fontSize: 13, fontWeight: 700, color: "var(--d-danger-fg, #7f1d1d)" }}>{saveError}</div>
      )}
      <DeathRecordPanel animal={animal} onCorrected={(u) => { setAnimal(u); onUpdate(u); }} />

      {/* Historical record banner */}
      {isImported(animal) && (
        <div style={{ background: "var(--d-warning-bg, #fef3c7)", border: "1px solid var(--d-warning-edge, #fde68a)", borderRadius: 8, padding: "10px 16px", marginBottom: 14, fontSize: 13, color: "var(--d-orange-fg, #92400e)", display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 18 }}>📦</span>
          <div>
            <strong>Historical Record</strong> — This animal was imported from ShelterBuddy. It is excluded from the active kennel view and dashboard counts but is fully accessible here for history and reporting.
          </div>
        </div>
      )}
      {/* Header */}
      <div style={{ display: "flex", alignItems: "flex-start", gap: 16, marginBottom: 20 }}>
        <button className="btn btn-secondary btn-sm" onClick={() => router.push("/animals")}>
          ← Back to Animals
        </button>
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <h1 style={{ fontSize: 24, fontWeight: 800 }}>{animal.name}</h1>
            <StatusBadge status={animal.status} />
            {intakeHistory.length > 0 && (
              <span className="pill" style={{ background: "var(--d-warning-bg, #fef3c7)", color: "var(--d-orange-fg, #92400e)", padding: "2px 8px", borderRadius: 20, fontSize: 11, fontWeight: 700 }}>
                {isInCareStatus(animal.status) ? `Return #${intakeHistory[0].intake_number} — Current` : `${intakeHistory.length} previous intake${intakeHistory.length !== 1 ? "s" : ""}`}
              </span>
            )}
            {animal.sub_status && <span className="pill" style={{ background: "var(--d-info-bg, #e0f2fe)", color: "var(--d-info-fg, #0369a1)", padding: "2px 8px", borderRadius: 20, fontSize: 11, fontWeight: 600 }}>{animal.sub_status}</span>}
            {animal.is_dangerous && <span className="pill" style={{ background: "var(--d-danger-bg, #fee2e2)", color: "var(--d-danger-fg, #dc2626)", padding: "2px 8px", borderRadius: 20, fontSize: 11, fontWeight: 700 }}>🚨 DANGEROUS</span>}
            {animal.is_cruelty_case && <span className="pill" style={{ background: "var(--d-danger-bg, #fee2e2)", color: "var(--d-danger-fg, #dc2626)", padding: "2px 8px", borderRadius: 20, fontSize: 11, fontWeight: 700 }}>⚠️ CRUELTY CASE</span>}
          </div>
          <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>
            {animal.id} · {animal.species} · {animal.breed} · {daysInCare} days in care
          </div>
          {animal.status === "Transferred" && animal.transferred_to && (
            <div style={{ marginTop: 6, display: "inline-flex", alignItems: "center", gap: 6, background: "var(--d-purple-bg, #ede9fe)", border: "1px solid var(--d-purple-edge, #c4b5fd)", borderRadius: 7, padding: "5px 12px", fontSize: 12 }}>
              🚌 Transferred to <strong>{animal.transferred_to}</strong>
              {animal.transfer_date && <span style={{ color: "var(--d-purple-fg, #7c3aed)" }}>on {animal.transfer_date}</span>}
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={printKennelCard}>🖨 Kennel Card</button>
          <button className="btn btn-secondary btn-sm" onClick={handlePrintIntakeForm}>🖨 Intake Form</button>
          <a
            href={`/bite-reports/new?type=animal_human&animalId=${animal.id}&animalName=${encodeURIComponent(animal.name)}&species=${encodeURIComponent(animal.species || "")}&breed=${encodeURIComponent(animal.breed || "")}&color=${encodeURIComponent(animal.color || "")}&microchip=${encodeURIComponent(animal.microchip || "")}`}
            className="btn btn-ghost btn-sm"
            style={{ textDecoration: "none" }}
            title="File an animal bite report involving this animal"
          >🦷 Bite Report</a>
          {saving && <span style={{ color: "var(--teal)", fontSize: 12, alignSelf: "center" }}>Saving…</span>}
        </div>
      </div>

      {/* Behavior Flags */}
      {Object.keys(flags).filter((k) => flags[k]).length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 14 }}>
          {BEHAVIOR_FLAGS.filter((f) => flags[f.id]).map((f) => (
            <span key={f.id} className="flag-chip" style={{ borderColor: edgeColor(f.color), background: bgColor(`${f.color}20`), color: fgColor(f.color) }}>
              {f.icon} {f.label}
            </span>
          ))}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "200px 1fr", gap: 20, alignItems: "start" }}>
        {/* Left column — photo + quick info */}
        <div>
          <div style={{ marginBottom: 12 }}>
            <DragDropUpload
              onFiles={handleProfilePhotoDrop}
              accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif"
              maxSizeMB={10}
              disabled={photoUploading}
            >
              {animal.photo_url ? (
                <img src={animal.photo_url} alt={animal.name} style={{ width: "100%", aspectRatio: "1/1", borderRadius: 12, objectFit: "cover", border: "2px solid var(--border)" }} />
              ) : (
                <div style={{ width: "100%", aspectRatio: "1/1", borderRadius: 12, background: "var(--d-surface-alt, #f1f5f9)", border: "2px dashed var(--border)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 14, color: "var(--text-muted)" }}>
                  <span style={{ fontSize: 48 }}>{animal.species === "Dog" ? "🐕" : animal.species === "Cat" ? "🐈" : "🐾"}</span>
                  <span style={{ fontSize: 11 }}>Drop photo here</span>
                </div>
              )}
            </DragDropUpload>
            <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
              <label style={{ flex: 1 }}>
                <span className="btn btn-secondary btn-sm" style={{ cursor: "pointer", display: "flex", justifyContent: "center" }}>
                  {photoUploading ? "Uploading…" : "📷 Change"}
                </span>
                <input type="file" accept="image/*,image/heic,image/heif" style={{ display: "none" }} onChange={handlePhotoUpload} />
              </label>
              {animal.photo_url && (
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowCropModal(true)}
                  title="Crop the current photo"
                  style={{ flex: 1 }}
                >
                  ✂️ Crop
                </button>
              )}
            </div>
          </div>

          {/* Quick stats */}
          {[
            ["Kennel", animal.kennel || "Unassigned"],
            ["Intake Date", formatDate(animal.intake_date)],
            ["Intake Type", animal.intake_type || "—"],
            ["Weight", animal.weight || "—"],
            ["Fixed", animal.fixed ? "Yes" : "No"],
            ["Microchip", animal.microchip || "None"],
          ].map(([l, v]) => (
            <div key={l} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", borderBottom: "1px solid var(--border-light)", fontSize: 12 }}>
              <span style={{ color: "var(--text-secondary)" }}>{l}</span>
              <span style={{ fontWeight: 600 }}>{v}</span>
            </div>
          ))}

          <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
            <select
              className="form-select"
              value={animal.status}
              disabled={animal.status === "Died in Care"}
              onChange={(e) => {
                if (e.target.value === "Died in Care") { setShowDiedInCare(true); return; }
                if (e.target.value === "Hold") { setShowHoldModal(true); return; }
                save({ status: e.target.value, sub_status: undefined });
              }}
              style={{ fontSize: 12 }}
            >
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
            {SUB_STATUSES[animal.status] && (
              <select
                className="form-select"
                value={animal.sub_status || ""}
                onChange={(e) => save({ sub_status: e.target.value || undefined })}
                style={{ fontSize: 12 }}
              >
                <option value="">— Sub-status —</option>
                {SUB_STATUSES[animal.status].map((s) => <option key={s}>{s}</option>)}
              </select>
            )}
            {animal.status !== "Died in Care" && <button className="btn btn-secondary btn-sm" onClick={() => setShowKennelMove(true)}>📍 Move Kennel</button>}
            {!["Adopted", "Euthanized", "Died in Care", "Foster", "Transferred", "Redeemed"].includes(animal.status) && (
              <button className="btn btn-sm" style={{ background: "var(--d-success-fill, #16a34a)", color: "#fff", borderColor: "var(--d-success-edge, #16a34a)" }} onClick={() => setShowAdoptionModal(true)}>🏡 Process Adoption</button>
            )}
            {!["Adopted", "Euthanized", "Died in Care", "Foster", "Transferred", "Redeemed"].includes(animal.status) && (
              <button className="btn btn-sm" style={{ background: "var(--d-info-fill, #0891b2)", color: "#fff", borderColor: "var(--d-info-edge, #0891b2)" }} onClick={() => setShowRedemptionWizard(true)}>🔑 Redeem to Owner</button>
            )}
            {animal.status === "Adopted" && (
              <button className="btn btn-sm" style={{ background: "var(--d-warning-fill, #f59e0b)", color: "#fff", borderColor: "var(--d-warning-edge, #f59e0b)" }} onClick={() => setShowReturnModal(true)}>↩ Return Animal</button>
            )}
            {!isDeceased(animal) && (
              <button className="btn btn-danger btn-sm" onClick={() => setShowEuthForm(true)}>☠ Euthanize</button>
            )}
          </div>
        </div>

        {/* Right column — collapsible sections */}
        <div>
          {/* Animal Info */}
          <CollapsibleSection title="Animal Information">
            <div className="grid-3">
              <F label="Name">
                <input className="form-input" defaultValue={animal.name} onBlur={(e) => save({ name: e.target.value })} />
              </F>
              <F label="Species">
                <input className="form-input" value={animal.species} readOnly />
              </F>
              <F label="Breed">
                <select className="form-select" value={animal.breed || ""} onChange={(e) => save({ breed: e.target.value })}>
                  {(animal.species === "Cat" ? ALL_BREEDS_CAT : ALL_BREEDS_DOG).map((b) => <option key={b} value={b}>{b || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Sex">
                <select className="form-select" value={animal.sex || ""} onChange={(e) => save({ sex: e.target.value })}>
                  {["Unknown", "Male", "Female"].map((s) => <option key={s}>{s}</option>)}
                </select>
              </F>
              <div className="form-group" style={{ gridColumn: "1 / -1" }}>
                <label className="form-label">Estimated Age</label>
                <AgeInput value={animal.age || ""} onChange={(v) => save({ age: v || undefined })} />
              </div>
              <F label="Exact DOB (optional)">
                <DateInput className="form-input" value={animal.dob || ""} onChange={(e) => {
                  const iso = e.target.value;
                  save({ dob: iso || null, ...(iso ? { age: dobToAgeEstimate(iso) } : {}) });
                }} />
                {animal.dob && <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 3 }}>{animal.dob}</div>}
              </F>
              <F label="Weight">
                <input className="form-input" defaultValue={animal.weight || ""} onBlur={(e) => save({ weight: e.target.value })} />
              </F>
              <F label="Size">
                <select className="form-select" value={animal.size || ""} onChange={(e) => save({ size: e.target.value })}>
                  {SIZE_OPTIONS.map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Fixed">
                <select className="form-select" value={animal.fixed ? "Yes" : "No"} onChange={(e) => save({ fixed: e.target.value === "Yes" })}>
                  {["Yes", "No"].map((o) => <option key={o}>{o}</option>)}
                </select>
              </F>
              <F label="Primary Color">
                <select className="form-select" value={animal.color || ""} onChange={(e) => save({ color: e.target.value })}>
                  {ALL_COLORS.map((c) => <option key={c} value={c}>{c || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Secondary Color">
                <select className="form-select" value={animal.secondary_color || ""} onChange={(e) => save({ secondary_color: e.target.value })}>
                  {ALL_COLORS.map((c) => <option key={c} value={c}>{c || "— None —"}</option>)}
                </select>
              </F>
              <F label="Coat Type">
                <select className="form-select" value={animal.coat_type || ""} onChange={(e) => save({ coat_type: e.target.value })}>
                  {COAT_TYPES.map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Ear Type">
                <select className="form-select" value={animal.ear_type || ""} onChange={(e) => save({ ear_type: e.target.value })}>
                  {EAR_TYPES.map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Eye Color">
                <select className="form-select" value={animal.eye_color || ""} onChange={(e) => save({ eye_color: e.target.value })}>
                  {EYE_COLORS.map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
            </div>
            <F label="Markings / Description">
              <textarea className="form-textarea" defaultValue={animal.markings || ""} onBlur={(e) => save({ markings: e.target.value })} rows={2} />
            </F>
          </CollapsibleSection>

          {/* Intake Info */}
          <CollapsibleSection title="Intake Information">
            <div className="grid-3">
              <F label="Intake Type">
                <input className="form-input" value={animal.intake_type || ""} readOnly />
              </F>
              <F label="Intake Date">
                <DateInput className="form-input" value={animal.intake_date || ""} onChange={(e) => save({ intake_date: e.target.value })} />
              </F>
              <F label="Circumstance">
                <select className="form-select" value={animal.circumstance || ""} onChange={(e) => save({ circumstance: e.target.value })}>
                  {CIRCUMSTANCE_TYPES.map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
              <F label="ACO Record #">
                <input className="form-input" defaultValue={animal.aco_record || ""} onBlur={(e) => save({ aco_record: e.target.value })} />
              </F>
              <F label="Case Number">
                <input className="form-input" defaultValue={animal.case_number || ""} onBlur={(e) => save({ case_number: e.target.value })} />
              </F>
              <F label="Intake Condition">
                <select className="form-select" value={animal.intake_condition || ""} onChange={(e) => save({ intake_condition: e.target.value })}>
                  {["", "Good", "Fair", "Poor", "Critical", "Unknown"].map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Intake Behavior">
                <select className="form-select" value={animal.intake_behavior || ""} onChange={(e) => save({ intake_behavior: e.target.value })}>
                  {["", "Friendly", "Fearful", "Aggressive", "Anxious", "Calm", "Unknown"].map((o) => <option key={o} value={o}>{o || "— Select —"}</option>)}
                </select>
              </F>
              <F label="Found Address">
                <input className="form-input" defaultValue={animal.found_address || ""} onBlur={(e) => save({ found_address: e.target.value })} />
              </F>
              <F label="Found City">
                <input className="form-input" defaultValue={animal.found_city || ""} onBlur={(e) => save({ found_city: e.target.value })} />
              </F>
            </div>
            {animal.injuries && (
              <F label="Injuries / Medical Notes at Intake">
                <textarea className="form-textarea" defaultValue={animal.injuries} onBlur={(e) => save({ injuries: e.target.value })} rows={2} />
              </F>
            )}
          </CollapsibleSection>

          {/* Intake History — every time this animal has come in and out of our care */}
          <CollapsibleSection title={`Intake History (${intakeHistory.length + 1})`} color="#b45309" defaultOpen={intakeHistory.length > 0}>
            {(() => {
              const outcomeDetail = (outcome?: string, date?: string): string | undefined => {
                if (!outcome) return undefined;
                if (outcome === "Adopted") {
                  const rec = adoptionRecords.find((a) => a.adoption_date === date) || adoptionRecords[0];
                  return rec ? `Adopter: ${rec.adopter_name}` : undefined;
                }
                if (outcome === "Transferred") {
                  const rec = animalTransfers.find((t) => t.date === date) || animalTransfers[0];
                  return rec?.rescue_group_name ? `Rescue: ${rec.rescue_group_name}` : undefined;
                }
                if (outcome === "Returned to Owner") {
                  const rec = redemptions.find((r) => r.redemption_date === date) || redemptions[0];
                  return rec?.officer ? `Processed by: ${rec.officer}` : undefined;
                }
                return undefined;
              };

              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
                  {intakeHistory.map((h) => {
                    const detail = outcomeDetail(h.previous_outcome, h.previous_outcome_date);
                    return (
                      <div key={h.id}>
                        <div style={{ border: "1px solid var(--border)", borderTop: "3px solid var(--d-orange-edge, #b45309)", borderRadius: 8, padding: "12px 16px", marginBottom: 8 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                            <span style={{ fontWeight: 800, fontSize: 13 }}>INTAKE #{h.intake_number} — {formatDate(h.intake_date)}</span>
                            {(h.return_reason === "Cruelty Seizure" || h.return_reason === "Post-Adoption Return") && (
                              <span className="pill" style={{ background: "var(--d-danger-bg, #fee2e2)", color: "var(--d-danger-fg, #dc2626)", padding: "2px 8px", borderRadius: 20, fontSize: 10, fontWeight: 700 }}>⚠ FLAGGED</span>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: "var(--text-secondary)", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                            {h.intake_method && <div>Method: {h.intake_method}</div>}
                            {h.return_reason && <div>Return Reason: {h.return_reason}</div>}
                            {h.returned_by_type && <div>Returned By: {h.returned_by_type}{h.returned_by_name ? ` (${h.returned_by_name})` : ""}</div>}
                            {h.location_found && <div>Location: {h.location_found}</div>}
                            {h.intake_officer && <div>Officer: {h.intake_officer}</div>}
                            {h.previous_outcome && <div>Previous Outcome: {h.previous_outcome}{h.previous_outcome_date ? ` ${formatDate(h.previous_outcome_date)}` : ""}</div>}
                          </div>
                          {h.return_reason_notes && <div style={{ fontSize: 12, marginTop: 6, fontStyle: "italic", color: "var(--text-secondary)" }}>&ldquo;{h.return_reason_notes}&rdquo;</div>}
                          {(h.photos && h.photos.length > 0) && (
                            <div style={{ display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                              {h.photos.map((url, i) => (
                                <img key={i} src={url} alt="" style={{ width: 48, height: 48, borderRadius: 6, objectFit: "cover", border: "1px solid var(--border)" }} />
                              ))}
                            </div>
                          )}
                        </div>
                        {h.previous_outcome && (
                          <div style={{ background: "var(--d-surface-alt, #f8fafc)", border: "1px solid var(--border-light)", borderRadius: 8, padding: "8px 16px", marginBottom: 8, fontSize: 12 }}>
                            <strong>OUTCOME:</strong> {h.previous_outcome}{h.previous_outcome_date ? ` — ${formatDate(h.previous_outcome_date)}` : ""}
                            {detail && <div style={{ color: "var(--text-secondary)", marginTop: 2 }}>{detail}</div>}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Synthetic Intake #1 — the animal's original intake, which predates the animal_intake_history table */}
                  <div style={{ border: "1px solid var(--border)", borderTop: "3px solid var(--d-border, #64748b)", borderRadius: 8, padding: "12px 16px" }}>
                    <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>INTAKE #1 — {formatDate(animal.intake_date)}</div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                      {animal.intake_method && <div>Method: {animal.intake_method}</div>}
                      {animal.intake_type && <div>Intake Type: {animal.intake_type}</div>}
                      {animal.circumstance && <div>Circumstance: {animal.circumstance}</div>}
                      {animal.processed_by_employee && <div>Officer: {animal.processed_by_employee}</div>}
                    </div>
                  </div>
                </div>
              );
            })()}
          </CollapsibleSection>

          {/* Identification */}
          <CollapsibleSection title="Identification">
            <div className="grid-3">
              <F label="Microchip #">
                {animal.microchip && <MicrochipBadge chip={animal.microchip} compact />}
                <div style={{ display: "flex", gap: 6, marginTop: animal.microchip ? 4 : 0 }}>
                  <input
                    className="form-input"
                    defaultValue={animal.microchip || ""}
                    onBlur={(e) => { save({ microchip: e.target.value }); setChipLookupResult(null); }}
                    placeholder="Scan or type"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleChipLookup(animal.microchip || "")}
                    disabled={!animal.microchip || chipLooking}
                    title="Search internal registry + open national database"
                    style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                  >
                    {chipLooking ? "…" : "🔍 Lookup"}
                  </button>
                </div>
                {chipLookupResult !== null && (
                  <div style={{
                    marginTop: 6, padding: "8px 10px", borderRadius: 7, fontSize: 12,
                    background: chipLookupResult.foundInRegistry ? "var(--d-warning-bg, #fef3c7)" : chipLookupResult.animalName ? "var(--d-success-bg, #f0fdf4)" : "var(--d-surface-alt, #f1f5f9)",
                    border: `1px solid ${chipLookupResult.foundInRegistry ? "var(--d-warning-edge, #fbbf24)" : chipLookupResult.animalName ? "var(--d-success-edge, #86efac)" : "var(--d-border, #e2e8f0)"}`,
                    color: chipLookupResult.foundInRegistry ? "var(--d-orange-fg, #92400e)" : "var(--d-text-secondary, #374151)",
                  }}>
                    {chipLookupResult.foundInRegistry ? (
                      <>
                        <strong>⚠ Registered owner:</strong> {chipLookupResult.ownerName ?? "Unknown"}
                        {chipLookupResult.ownerPhone && ` · ${chipLookupResult.ownerPhone}`}
                        {chipLookupResult.ownerEmail && ` · ${chipLookupResult.ownerEmail}`}
                        {chipLookupResult.animalName && ` (registered to: ${chipLookupResult.animalName})`}
                      </>
                    ) : chipLookupResult.animalName ? (
                      <>✓ Found in animals table: <strong>{chipLookupResult.animalName}</strong> — no registry owner record</>
                    ) : (
                      <>No match in MCAS registry</>
                    )}
                    {" "}
                    <a
                      href={`/search?tab=microchip&chip=${encodeURIComponent(animal.microchip || "")}`}
                      style={{ color: "var(--teal)", fontWeight: 700, textDecoration: "none" }}
                    >
                      🔬 Full Search + National Databases →
                    </a>
                  </div>
                )}
              </F>
              <F label="Microchip Brand">
                <input className="form-input" defaultValue={animal.microchip_brand || ""} onBlur={(e) => save({ microchip_brand: e.target.value })} />
              </F>
              <F label="Microchip Implant Date">
                <DateInput className="form-input" value={animal.microchip_date || ""} onChange={(e) => save({ microchip_date: e.target.value })} />
              </F>
              <F label="Rabies Tag #">
                <input className="form-input" defaultValue={animal.rabies_tag || ""} onBlur={(e) => save({ rabies_tag: e.target.value })} />
              </F>
              <F label="Rabies Expiry">
                <DateInput className="form-input" value={animal.rabies_expiry || ""} onChange={(e) => save({ rabies_expiry: e.target.value })} />
              </F>
              <F label="Shelter Tag #">
                <input className="form-input" defaultValue={animal.shelter_tag || ""} onBlur={(e) => save({ shelter_tag: e.target.value })} />
              </F>
              <F label="Barcode">
                <input className="form-input" defaultValue={animal.bar_code || ""} onBlur={(e) => save({ bar_code: e.target.value })} />
              </F>
            </div>
          </CollapsibleSection>

          {/* Behavior Flags */}
          <CollapsibleSection title="Behavior Flags">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {BEHAVIOR_FLAGS.map((flag) => (
                <button
                  key={flag.id}
                  onClick={() => toggleFlag(flag.id)}
                  className="flag-chip"
                  style={{
                    borderColor: flags[flag.id] ? edgeColor(flag.color) : "var(--d-border, #e2e8f0)",
                    background: flags[flag.id] ? bgColor(`${flag.color}20`) : "var(--d-surface, #fff)",
                    color: flags[flag.id] ? fgColor(flag.color) : "var(--text-muted)",
                  }}
                >
                  {flag.icon} {flag.label}
                </button>
              ))}
            </div>
          </CollapsibleSection>

          {/* Medical Records */}
          <CollapsibleSection title={`Medical Records (${animalMed.length})`} color="#0ea5e9">
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
              <button className="btn btn-primary btn-sm" onClick={() => setShowAddMed(!showAddMed)}>+ Add Medical Record</button>
            </div>
            {showAddMed && (
              <div style={{ background: "var(--d-info-bg, #f0f9ff)", border: "1px solid var(--d-info-edge, #bae6fd)", borderRadius: 8, padding: 14, marginBottom: 12 }}>
                {medSaved && (
                  <div style={{ background: "var(--d-success-bg, #f0fdf4)", border: "1px solid var(--d-success-edge, #86efac)", borderRadius: 6, padding: "8px 12px", marginBottom: 10, fontSize: 13, color: "var(--d-success-fg, #15803d)", fontWeight: 600 }}>
                    ✓ Medical record added
                  </div>
                )}
                <div className="grid-2">
                  <div className="form-group">
                    <label className="form-label">Type</label>
                    <select className="form-select" value={medType} onChange={(e) => { setMedType(e.target.value); setMedDesc(""); }}>
                      {MEDICAL_TYPES.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">
                      {medType === "Treatment" ? "Category" : "Description"}
                    </label>
                    <select className="form-select" value={medDesc} onChange={(e) => setMedDesc(e.target.value)}>
                      <option value="">— Select —</option>
                      {(MEDICAL_DESC_MAP[medType] || []).map((d) => <option key={d}>{d}</option>)}
                    </select>
                  </div>
                  {/* Medication search — shown for Treatment; also available for other types */}
                  {medType === "Treatment" && (
                    <div className="form-group" style={{ gridColumn: "1 / -1" }}>
                      <label className="form-label">Medication Name <span style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>(search library or type custom)</span></label>
                      <MedicationSearch
                        value={medMedName}
                        species={animal.species}
                        onChange={(name) => {
                          setMedMedName(name);
                        }}
                        placeholder="Search medication library…"
                      />
                      {medMedName.trim() && (
                        <div style={{ fontSize: 11, color: "var(--d-info-fg, #0369a1)", marginTop: 3 }}>
                          Saves as record name (overrides category above)
                        </div>
                      )}
                    </div>
                  )}
                  <div className="form-group">
                    <label className="form-label">Date</label>
                    <DateInput className="form-input" value={medDate} onChange={(e) => setMedDate(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Vet / Staff</label>
                    <StaffSelect value={medVet} onChange={setMedVet} placeholder="— None —" />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Next Due</label>
                    <DateInput className="form-input" value={medNextDue} onChange={(e) => setMedNextDue(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Status</label>
                    <select className="form-select" value={medStatus} onChange={(e) => setMedStatus(e.target.value)}>
                      <option value="">— None —</option>
                      {["Pending", "Completed", "Overdue"].map((s) => <option key={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
                {/* Diagnostic test result fields */}
                {isDiagnosticTest(medType) && (
                  <div style={{ background: "var(--d-success-bg, #f0fdf4)", border: "1px solid var(--d-success-edge, #86efac)", borderRadius: 7, padding: "10px 12px", marginBottom: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--d-success-fg, #15803d)", marginBottom: 8, letterSpacing: 0.5 }}>🔬 Test Result</div>
                    <div className="grid-2">
                      <div className="form-group">
                        <label className="form-label">Result</label>
                        <select className="form-select" value={medTestResult} onChange={(e) => setMedTestResult(e.target.value)}>
                          {TEST_RESULT_OPTIONS.map((r) => <option key={r}>{r}</option>)}
                        </select>
                      </div>
                      <div className="form-group">
                        <label className="form-label">Tested By</label>
                        <StaffSelect value={medTestedBy} onChange={setMedTestedBy} placeholder="— None —" />
                      </div>
                    </div>
                  </div>
                )}
                <div style={{ borderTop: "1px solid var(--d-info-edge, #bae6fd)", margin: "8px 0 10px", paddingTop: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "var(--d-info-fg, #0369a1)", marginBottom: 8, letterSpacing: 0.5 }}>Additional Details</div>
                  <div className="grid-2">
                    <div className="form-group">
                      <label className="form-label">Lot Number</label>
                      <input className="form-input" value={medLotNumber} onChange={(e) => setMedLotNumber(e.target.value)} placeholder="e.g. AB12345" />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Manufacturer</label>
                      <input className="form-input" value={medManufacturer} onChange={(e) => setMedManufacturer(e.target.value)} placeholder="e.g. Merck" />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Route</label>
                      <select className="form-select" value={medRoute} onChange={(e) => setMedRoute(e.target.value)}>
                        <option value="">— None —</option>
                        {["Oral","Subcutaneous","Intramuscular","Intranasal","Topical","Intravenous","Other"].map((r) => <option key={r}>{r}</option>)}
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Dosage</label>
                      <input className="form-input" value={medDosage} onChange={(e) => setMedDosage(e.target.value)} placeholder="e.g. 1 ml or 2 tabs" />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Result</label>
                      <select className="form-select" value={medResult} onChange={(e) => setMedResult(e.target.value)}>
                        <option value="">— None —</option>
                        {["Positive","Negative","Pending","Inconclusive"].map((r) => <option key={r}>{r}</option>)}
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Cost ($)</label>
                      <input className="form-input" type="number" min="0" step="0.01" value={medCost} onChange={(e) => setMedCost(e.target.value)} placeholder="0.00" />
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Notes</label>
                    <textarea className="form-textarea" rows={2} value={medNotes} onChange={(e) => setMedNotes(e.target.value)} placeholder="Any additional notes…" />
                  </div>
                </div>
                {/* IDEXX ordering toggle — shown for diagnostic tests when IDEXX is configured */}
                {isDiagnosticTest(medType) && (idexxEnabled || IS_DEMO) && (
                  <div style={{ background: "var(--d-info-bg, #eff6ff)", border: "1px solid var(--d-info-edge, #93c5fd)", borderRadius: 7, padding: "10px 12px", marginBottom: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: medIdexxOrder ? 8 : 0 }}>
                      <div style={{ background: "var(--d-navy-fill, #1a3a6b)", color: "#fff", borderRadius: 5, padding: "2px 8px", fontSize: 11, fontWeight: 800 }}>IDEXX</div>
                      <span style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>Order via IDEXX VetConnect PLUS</span>
                      {IS_DEMO && <span style={{ fontSize: 10, color: "var(--d-orange-fg, #b45309)", background: "var(--d-warning-bg, #fef3c7)", border: "1px solid var(--d-warning-edge, #fde68a)", borderRadius: 4, padding: "1px 6px", fontWeight: 700 }}>DEMO</span>}
                      <button
                        type="button"
                        onClick={() => setMedIdexxOrder((v) => !v)}
                        style={{ padding: "4px 14px", borderRadius: 20, border: "none", cursor: "pointer", fontWeight: 700, fontSize: 12, background: medIdexxOrder ? "var(--d-navy-fill, #1a3a6b)" : "var(--d-neutral-bg, #e2e8f0)", color: medIdexxOrder ? "#fff" : "var(--d-text-muted, #64748b)", transition: "all 0.15s" }}
                      >
                        {medIdexxOrder ? "ON" : "OFF"}
                      </button>
                    </div>
                    {medIdexxOrder && (
                      <div style={{ fontSize: 12, color: "var(--d-info-fg, #1e40af)" }}>
                        {getIdexxTestCode(medType) ? (
                          <span>Test code: <code style={{ background: "var(--d-info-bg, #dbeafe)", padding: "1px 5px", borderRadius: 3 }}>{getIdexxTestCode(medType)}</code> — will be sent to IDEXX on save{IS_DEMO ? " (simulated)" : ""}</span>
                        ) : (
                          <div>
                            <div style={{ marginBottom: 4 }}>No automatic code for this test type — enter manually:</div>
                            <input
                              className="form-input"
                              style={{ fontSize: 12 }}
                              placeholder="IDEXX test code (e.g. FELV_ONLY)"
                              value={medIdexxManualCode}
                              onChange={(e) => setMedIdexxManualCode(e.target.value)}
                            />
                          </div>
                        )}
                        {IS_DEMO && <div style={{ marginTop: 4, color: "var(--d-orange-fg, #92400e)", fontSize: 11 }}>Demo: result will auto-populate after ~30 seconds to simulate the workflow.</div>}
                      </div>
                    )}
                  </div>
                )}
                {medErr && (
                  <div style={{ background: "var(--d-danger-bg, #fee2e2)", border: "1px solid var(--d-danger-edge, #fca5a5)", borderRadius: 7, padding: "8px 12px", marginBottom: 8, fontSize: 12, color: "var(--d-danger-fg, #dc2626)", lineHeight: 1.5 }}>
                    ⚠️ {medErr}
                  </div>
                )}
                {idexxOrderErr && (
                  <div style={{ background: "var(--d-warning-bg, #fff7ed)", border: "1px solid var(--d-orange-edge, #fed7aa)", borderRadius: 7, padding: "8px 12px", marginBottom: 8, fontSize: 12, color: "var(--d-orange-fg, #c2410c)", lineHeight: 1.5 }}>
                    ⚠️ {idexxOrderErr}
                  </div>
                )}
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <button className="btn btn-primary btn-sm" onClick={handleAddMedical} disabled={medSaving || medSaved || idexxOrdering}>
                    {medSaving ? "Saving…" : medSaved ? "✓ Saved" : idexxOrdering ? "Ordering…" : "Save Record"}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => { setShowAddMed(false); setMedErr(""); setIdexxOrderErr(""); }}>Cancel</button>
                  {idexxOrdering && <span style={{ fontSize: 12, color: "var(--d-heading, #1a3a6b)", fontWeight: 600 }}>Sending to IDEXX…</span>}
                </div>
              </div>
            )}
            {/* Confirm All banner — includes null-status records (also unconfirmed) */}
            {(() => {
              const scheduled = animalMed.filter((m) => !m.status || m.status === "Scheduled" || m.status === "Pending");
              if (!scheduled.length) return null;
              return (
                <div style={{ background: "var(--d-warning-bg, #fef3c7)", border: "1px solid var(--d-warning-edge, #fde68a)", borderRadius: 8, padding: "10px 14px", marginBottom: 12, display: "flex", alignItems: "center", gap: 12 }}>
                  <span style={{ fontSize: 18 }}>🕐</span>
                  <div style={{ flex: 1, fontSize: 13, color: "var(--d-orange-fg, #92400e)", fontWeight: 600 }}>
                    {scheduled.length} vaccine{scheduled.length !== 1 ? "s" : ""} scheduled but not yet confirmed as given
                  </div>
                  <button
                    className="btn btn-sm"
                    style={{ background: "var(--d-orange-fill, #d97706)", color: "#fff", borderColor: "var(--d-orange-edge, #d97706)" }}
                    onClick={handleBatchConfirmAll}
                    disabled={batchConfirming}
                  >
                    {batchConfirming ? "Confirming…" : "✓ Confirm All Given"}
                  </button>
                </div>
              );
            })()}

            {/* Vaccine confirm card */}
            {confirmVaccine && (
              <div style={{ background: confirmVaccine.action === "administered" ? "var(--d-success-bg, #f0fdf4)" : confirmVaccine.action === "declined" ? "var(--d-danger-bg, #fee2e2)" : "var(--d-surface-alt, #f1f5f9)", border: `1px solid ${confirmVaccine.action === "administered" ? "var(--d-success-edge, #86efac)" : confirmVaccine.action === "declined" ? "var(--d-danger-edge, #fca5a5)" : "var(--d-border, #cbd5e1)"}`, borderRadius: 8, padding: "14px 16px", marginBottom: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10 }}>
                  {confirmVaccine.action === "administered" ? "✅ Confirm Vaccine Given" : confirmVaccine.action === "declined" ? "❌ Decline Vaccine" : "— Skip Vaccine"}
                  {" — "}<span style={{ fontWeight: 400 }}>{confirmVaccine.record.description}</span>
                </div>
                {confirmVaccine.action === "administered" ? (
                  <div className="grid-2" style={{ marginBottom: 8 }}>
                    <div className="form-group">
                      <label className="form-label">Date Administered</label>
                      <DateInput className="form-input" value={confirmDate} onChange={(e) => setConfirmDate(e.target.value)} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Administered By</label>
                      <StaffSelect value={confirmVet} onChange={setConfirmVet} placeholder="— Select staff —" />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Lot Number</label>
                      <input className="form-input" value={confirmLot} onChange={(e) => setConfirmLot(e.target.value)} placeholder="e.g. AB12345" />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Manufacturer</label>
                      <input className="form-input" value={confirmManufacturer} onChange={(e) => setConfirmMfr(e.target.value)} placeholder="e.g. Merck" />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Route</label>
                      <select className="form-select" value={confirmRoute} onChange={(e) => setConfirmRoute(e.target.value)}>
                        <option value="">— None —</option>
                        {["Subcutaneous","Intramuscular","Intranasal","Oral","Topical","Other"].map((r) => <option key={r}>{r}</option>)}
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Dosage</label>
                      <input className="form-input" value={confirmDosage} onChange={(e) => setConfirmDosage(e.target.value)} placeholder="e.g. 1 ml" />
                    </div>
                  </div>
                ) : null}
                <div className="form-group">
                  <label className="form-label">{confirmVaccine.action === "administered" ? "Notes (optional)" : "Reason"}</label>
                  <input className="form-input" value={confirmNotes} onChange={(e) => setConfirmNotes(e.target.value)} placeholder={confirmVaccine.action === "administered" ? "Any notes…" : "Reason for declining/skipping…"} />
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    className="btn btn-sm"
                    style={{ background: confirmVaccine.action === "administered" ? "var(--d-success-fill, #16a34a)" : confirmVaccine.action === "declined" ? "var(--d-danger-fill, #dc2626)" : "var(--d-neutral-fill, #64748b)", color: "#fff" }}
                    onClick={handleConfirmVaccine}
                    disabled={confirmSaving}
                  >
                    {confirmSaving ? "Saving…" : confirmVaccine.action === "administered" ? "Mark as Administered" : confirmVaccine.action === "declined" ? "Confirm Declined" : "Confirm Skipped"}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setConfirmVaccine(null)}>Cancel</button>
                </div>
              </div>
            )}

            {animalMed.length === 0 ? (
              <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No medical records</div>
            ) : (
              <table className="data-table">
                <thead><tr><th style={{ width: 28 }}></th><th>Type</th><th>Description</th><th>Date</th><th>Vet / Staff</th><th>Next Due</th><th></th></tr></thead>
                <tbody>
                  {animalMed.map((m) => {
                    const isDiag = isDiagnosticTest(m.type);
                    // Diagnostic tests use test_result; vaccines use the status/confirmation workflow.
                    const isScheduled = !isDiag && (!m.status || m.status === "Scheduled" || m.status === "Pending");

                    // Status icon — only for non-diagnostic records
                    const statusIcon = isDiag ? null : (() => {
                      const s = m.status;
                      if (s === "Administered" || s === "Completed") return <span title="Administered" style={{ color: "var(--d-success-fg, #16a34a)", fontSize: 14 }}>✅</span>;
                      if (!s || s === "Scheduled" || s === "Pending") return <span title="Scheduled — not yet confirmed as given" style={{ color: "var(--d-orange-fg, #d97706)", fontSize: 14 }}>🕐</span>;
                      if (s === "Declined") return <span title="Declined" style={{ color: "var(--d-danger-fg, #dc2626)", fontSize: 14 }}>❌</span>;
                      if (s === "Skipped") return <span title="Skipped" style={{ color: "var(--d-text-muted, #94a3b8)", fontSize: 13 }}>—</span>;
                      if (s === "Overdue") return <span title="Overdue" style={{ color: "var(--d-danger-fg, #dc2626)", fontSize: 14 }}>⚠️</span>;
                      return null;
                    })();

                    // Test result badge — only for diagnostic records
                    const testResultBadge = isDiag ? (() => {
                      const r = m.test_result || "Pending";
                      const cfg: Record<string, { bg: string; color: string; border: string }> = {
                        Negative:     { bg: "#dcfce7", color: "#15803d", border: "#86efac" },
                        Positive:     { bg: "#fee2e2", color: "#dc2626", border: "#fca5a5" },
                        Inconclusive: { bg: "#fef3c7", color: "#b45309", border: "#fde68a" },
                        Pending:      { bg: "#f1f5f9", color: "#64748b", border: "#cbd5e1" },
                      };
                      const c = cfg[r] || cfg.Pending;
                      return (
                        <span style={{ background: bgColor(c.bg), color: fgColor(c.color), border: `1px solid ${edgeColor(c.border)}`, borderRadius: 10, padding: "2px 8px", fontSize: 11, fontWeight: 700, whiteSpace: "nowrap" }}>
                          {r === "Positive" ? "🔴 " : r === "Negative" ? "🟢 " : r === "Inconclusive" ? "🟡 " : "⬜ "}{r}
                        </span>
                      );
                    })() : null;

                    const rowBg = isDiag
                      ? (m.test_result === "Positive" ? "#fff0f0" : m.test_result === "Pending" ? "#f8fafc" : undefined)
                      : (isScheduled ? "#fffbeb" : undefined);

                    return (
                      <tr key={m.id} style={{ background: bgColor(rowBg) }}>
                        <td style={{ textAlign: "center", paddingRight: 4 }}>
                          {isDiag ? <span title="Diagnostic Test" style={{ fontSize: 14 }}>🔬</span> : statusIcon}
                        </td>
                        <td><span className="badge" style={{ background: isDiag ? "var(--d-purple-bg, #f3e8ff)" : "var(--d-info-bg, #e0f2fe)", color: isDiag ? "var(--d-purple-fg, #7c3aed)" : "var(--d-info-fg, #0369a1)" }}>{m.type}</span></td>
                        <td style={{ fontWeight: isScheduled ? 700 : 600 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span>{m.description}</span>
                            {m.idexx_order_id && (
                              <span style={{ background: "var(--d-navy-fill, #1a3a6b)", color: "#fff", borderRadius: 4, padding: "1px 6px", fontSize: 10, fontWeight: 800, letterSpacing: 0.3 }}>IDEXX</span>
                            )}
                            {m.idexx_status === "Pending" && (
                              <span style={{ background: "var(--d-warning-bg, #fef3c7)", color: "var(--d-orange-fg, #92400e)", border: "1px solid var(--d-warning-edge, #fde68a)", borderRadius: 8, padding: "1px 7px", fontSize: 10, fontWeight: 700 }}>
                                ⏳ Awaiting Results
                              </span>
                            )}
                            {m.idexx_status === "Resulted" && m.idexx_result_data && (
                              <button
                                type="button"
                                onClick={() => setExpandedIdexx(expandedIdexx === m.id ? null : m.id)}
                                style={{ background: "var(--d-info-bg, #eff6ff)", color: "var(--d-info-fg, #1d4ed8)", border: "1px solid var(--d-info-edge, #93c5fd)", borderRadius: 8, padding: "1px 7px", fontSize: 10, fontWeight: 700, cursor: "pointer" }}
                              >
                                {expandedIdexx === m.id ? "▲ Hide Report" : "▼ View Report"}
                              </button>
                            )}
                            {IS_DEMO && m.idexx_status === "Resulted" && (
                              <span className="pill" style={{ background: "var(--d-warning-bg, #fef3c7)", color: "var(--d-orange-fg, #92400e)", borderRadius: 4, padding: "1px 6px", fontSize: 9, fontWeight: 700 }}>DEMO</span>
                            )}
                          </div>
                          {isDiag && <div style={{ marginTop: 3 }}>{testResultBadge}</div>}
                          {isDiag && m.idexx_accession_number && (
                            <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 1 }}>
                              Accession: <span style={{ fontFamily: "monospace" }}>{m.idexx_accession_number}</span>
                            </div>
                          )}
                          {isDiag && m.tested_by && <div style={{ fontSize: 10, color: "var(--text-muted)" }}>Tested by {m.tested_by}</div>}
                          {isScheduled && <div style={{ fontSize: 10, color: "var(--d-orange-fg, #d97706)", fontWeight: 600 }}>Not yet confirmed as given</div>}
                          {m.updated_by && !isScheduled
                            ? <div style={{ fontSize: 10, color: "var(--text-muted)", fontWeight: 400 }}>Edited by {m.updated_by}{m.updated_at ? ` · ${formatDate(m.updated_at.slice(0, 10))}` : ""}</div>
                            : m.updated_at && !isScheduled
                              ? <div style={{ fontSize: 10, color: "var(--text-muted)", fontWeight: 400 }}>Updated {formatDate(m.updated_at.slice(0, 10))}</div>
                              : null
                          }
                          {/* Expandable IDEXX result panel */}
                          {expandedIdexx === m.id && m.idexx_result_data && (
                            <div style={{ marginTop: 8, background: "var(--d-info-bg, #f0f9ff)", border: "1px solid var(--d-info-edge, #bae6fd)", borderRadius: 6, padding: "10px 12px", fontSize: 12 }}>
                              <div style={{ fontWeight: 700, color: "var(--d-info-fg, #0369a1)", marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>
                                <span style={{ background: "var(--d-navy-fill, #1a3a6b)", color: "#fff", borderRadius: 4, padding: "1px 6px", fontSize: 10 }}>IDEXX</span>
                                Full Result Report
                                {IS_DEMO && <span className="pill" style={{ background: "var(--d-warning-bg, #fef3c7)", color: "var(--d-orange-fg, #92400e)", borderRadius: 4, padding: "1px 5px", fontSize: 9, fontWeight: 700 }}>DEMO — Simulated IDEXX Result</span>}
                              </div>
                              {m.idexx_resulted_at && (
                                <div style={{ color: "var(--text-muted)", marginBottom: 6 }}>
                                  Resulted: {new Date(m.idexx_resulted_at).toLocaleString()}
                                </div>
                              )}
                              {Array.isArray((m.idexx_result_data as Record<string, unknown>).panels) && (
                                <table style={{ width: "100%", fontSize: 11, borderCollapse: "collapse" }}>
                                  <thead>
                                    <tr style={{ background: "var(--d-info-bg, #e0f2fe)" }}>
                                      <th style={{ padding: "4px 8px", textAlign: "left" }}>Panel</th>
                                      <th style={{ padding: "4px 8px", textAlign: "left" }}>Result</th>
                                      <th style={{ padding: "4px 8px", textAlign: "left" }}>Note</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {((m.idexx_result_data as Record<string, unknown>).panels as Array<{ name: string; result: string; note?: string }>).map((p, i) => (
                                      <tr key={i} style={{ borderTop: "1px solid var(--d-info-edge, #bae6fd)" }}>
                                        <td style={{ padding: "4px 8px" }}>{p.name}</td>
                                        <td style={{ padding: "4px 8px", fontWeight: 700, color: p.result === "POSITIVE" ? "var(--d-danger-fg, #dc2626)" : p.result === "NEGATIVE" ? "var(--d-success-fg, #15803d)" : "var(--d-orange-fg, #b45309)" }}>{p.result}</td>
                                        <td style={{ padding: "4px 8px", color: "var(--text-muted)" }}>{p.note || "—"}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                              {!!(m.idexx_result_data as Record<string, unknown>).performed_by && (
                                <div style={{ marginTop: 6, color: "var(--text-muted)", fontSize: 11 }}>
                                  Performed by: {String((m.idexx_result_data as Record<string, unknown>).performed_by)}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td style={{ fontSize: 12 }}>{formatDate(m.date)}</td>
                        <td style={{ fontSize: 12 }}>{m.vet || (isDiag ? m.tested_by : undefined) || "—"}</td>
                        <td style={{ fontSize: 12, color: m.next_due && new Date(m.next_due) < new Date() ? "var(--d-danger-fg, #dc2626)" : "var(--text-secondary)" }}>
                          {m.next_due ? formatDate(m.next_due) : "—"}
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                            {isScheduled && !isDiag && (
                              <>
                                <button
                                  className="btn btn-sm"
                                  style={{ background: "var(--d-success-fill, #16a34a)", color: "#fff", borderColor: "var(--d-success-edge, #16a34a)", fontSize: 11, padding: "3px 8px" }}
                                  onClick={() => openConfirm(m, "administered")}
                                  title="Confirm vaccine was given"
                                >✓ Given</button>
                                <button
                                  className="btn btn-sm"
                                  style={{ background: "var(--d-danger-bg, #fee2e2)", color: "var(--d-danger-fg, #dc2626)", borderColor: "var(--d-danger-edge, #fca5a5)", fontSize: 11, padding: "3px 7px" }}
                                  onClick={() => openConfirm(m, "declined")}
                                  title="Mark as declined"
                                >✗</button>
                                <button
                                  className="btn btn-sm"
                                  style={{ background: "var(--d-surface-alt, #f1f5f9)", color: "var(--d-text-muted, #64748b)", borderColor: "var(--d-border, #cbd5e1)", fontSize: 11, padding: "3px 7px" }}
                                  onClick={() => openConfirm(m, "skipped")}
                                  title="Mark as skipped"
                                >—</button>
                              </>
                            )}
                            <button
                              className="btn btn-ghost btn-sm"
                              style={{ fontSize: 13, padding: "3px 8px" }}
                              onClick={() => setEditMedRecord(m)}
                              title="Edit record"
                            >✏️</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </CollapsibleSection>

          {/* Notes */}
          <CollapsibleSection title={`Notes (${notes.length})`}>
            <div style={{ marginBottom: 12 }}>
              <textarea
                className="form-textarea"
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="Add a note…"
                rows={2}
                style={{ marginBottom: 6 }}
              />
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <select className="form-select" value={noteType} onChange={(e) => setNoteType(e.target.value)} style={{ maxWidth: 160, fontSize: 12 }}>
                  {["General", "Medical", "Behavioral", "Intake", "Adoption", "Administrative"].map((t) => <option key={t}>{t}</option>)}
                </select>
                <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer", fontSize: 12, color: notePopup ? "var(--d-orange-fg, #b45309)" : "var(--text-secondary)", fontWeight: notePopup ? 700 : 400, background: notePopup ? "var(--d-warning-bg, #fef3c7)" : "transparent", border: notePopup ? "1px solid var(--d-warning-edge, #fde68a)" : "1px solid transparent", borderRadius: 6, padding: "3px 10px" }}>
                  <input type="checkbox" checked={notePopup} onChange={(e) => setNotePopup(e.target.checked)} />
                  ⚠️ Popup alert
                </label>
                <button className="btn btn-primary btn-sm" onClick={handleAddNote} disabled={noteSaving || !newNote.trim()}>{noteSaving ? "Saving…" : "Add Note"}</button>
              </div>
              {noteError && <div role="alert" style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: "var(--d-danger-fg, #dc2626)" }}>{noteError}</div>}
            </div>
            {sortedNotes.map((n) => (
              <div key={n.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border-light)", background: n.popup ? "var(--d-warning-bg, #fffbeb)" : undefined, marginLeft: n.popup ? -8 : 0, marginRight: n.popup ? -8 : 0, paddingLeft: n.popup ? 8 : 0, paddingRight: n.popup ? 8 : 0, borderLeft: n.popup ? "3px solid var(--d-warning-edge, #f59e0b)" : undefined }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 2, gap: 6 }}>
                  <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                    <span className="badge" style={{ background: "var(--d-surface-alt, #f1f5f9)", color: "var(--d-text-secondary, #475569)" }}>{n.type}</span>
                    {n.popup && <span style={{ background: "var(--d-danger-bg, #fee2e2)", color: "var(--d-danger-fg, #dc2626)", fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 8, border: "1px solid var(--d-danger-edge, #fca5a5)" }}>POPUP ALERT</span>}
                  </div>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{n.date} {n.time}</span>
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ fontSize: 10, padding: "1px 6px", color: n.popup ? "var(--d-warning-fg, #f59e0b)" : "var(--text-muted)" }}
                      onClick={() => handleToggleNotePopup(n.id, !!n.popup)}
                      title={n.popup ? "Remove popup alert" : "Set as popup alert"}
                    >{n.popup ? "🔔" : "🔕"}</button>
                  </div>
                </div>
                {n.created_by && <div style={{ fontSize: 10, color: "var(--text-muted)", marginBottom: 2 }}>by {n.created_by}</div>}
                <div style={{ fontSize: 13 }}>{n.text}</div>
              </div>
            ))}
          </CollapsibleSection>

          {/* Kennel History */}
          {kennelMovesError && (
            <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "1px solid var(--d-danger-edge, #dc2626)", borderRadius: 8, padding: "8px 12px", marginBottom: 10, fontSize: 12, fontWeight: 700, color: "var(--d-danger-fg, #7f1d1d)" }}>
              Kennel history could not be loaded. This does not mean there is none. ({kennelMovesError})
            </div>
          )}
          {kennelMoves.length > 0 && (
            <CollapsibleSection title={`Kennel History (${kennelMoves.length})`} color="#64748b" defaultOpen={false}>
              <table className="data-table">
                <thead><tr><th>Date/Time</th><th>From</th><th>To</th><th>By</th></tr></thead>
                <tbody>
                  {kennelMoves.map((m) => (
                    <tr key={m.id}>
                      <td style={{ fontSize: 12 }}>{m.moved_at ? new Date(m.moved_at).toLocaleString() : "—"}</td>
                      <td style={{ fontSize: 12 }}>{m.from_kennel || "—"}</td>
                      <td style={{ fontSize: 12, fontWeight: 600 }}>{m.to_kennel || "—"}</td>
                      <td style={{ fontSize: 12 }}>{m.moved_by || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CollapsibleSection>
          )}

          {/* People */}
          <CollapsibleSection title={`People (${linkedPeople.length})`} color="#0369a1">
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
              <button className="btn btn-primary btn-sm" onClick={() => setShowLinkPerson(true)}>+ Link Person</button>
            </div>
            {linkedPeople.length === 0 ? (
              <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0", fontSize: 13 }}>No people linked to this animal yet.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {linkedPeople.map((lp) => (
                  <div key={lp.person_id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", background: "var(--bg-alt)", borderRadius: 8 }}>
                    <div style={{ flex: 1 }}>
                      <a href={`/people/${lp.person_id}`} style={{ fontWeight: 700, fontSize: 13, color: "var(--teal)", textDecoration: "none" }}>
                        {lp.person?.first_name} {lp.person?.last_name}
                      </a>
                      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{lp.person?.phone || "—"}{lp.person?.email ? ` · ${lp.person.email}` : ""}</div>
                    </div>
                    <span className="badge" style={{ background: "var(--d-info-bg, #e0f2fe)", color: "var(--d-info-fg, #0369a1)", fontSize: 11 }}>{lp.role}</span>
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ fontSize: 11, color: "var(--d-danger-fg, #dc2626)" }}
                      onClick={async () => { await unlinkAnimalFromPerson(animal.id, lp.person_id); setLinkedPeople((prev) => prev.filter((x) => x.person_id !== lp.person_id)); }}
                    >
                      Unlink
                    </button>
                  </div>
                ))}
              </div>
            )}
          </CollapsibleSection>

          {/* Documents */}
          <CollapsibleSection title={`Documents (${docs.length})`} color="#7c3aed">
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
              <button className="btn btn-primary btn-sm" onClick={() => setShowDocUpload(!showDocUpload)}>📎 Attach Document</button>
            </div>
            {showDocUpload && (
              <div style={{ background: "var(--d-purple-bg, #faf5ff)", border: "1px solid var(--d-purple-edge, #d8b4fe)", borderRadius: 8, padding: 14, marginBottom: 12 }}>
                <div className="grid-2">
                  <div className="form-group" style={{ gridColumn: "1 / -1" }}>
                    <label className="form-label">File *</label>
                    {!docFile ? (
                      <DragDropUpload
                        onFiles={(files) => setDocFile(files[0] || null)}
                        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.gif,.txt,.xls,.xlsx,.csv"
                        compact
                        label="Drop file here or click to browse"
                      />
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", background: "var(--bg-muted)", borderRadius: 8 }}>
                        <span style={{ fontSize: 18 }}>{docFile.type.startsWith("image/") ? "🖼️" : "📄"}</span>
                        <span style={{ fontSize: 12, fontWeight: 600, flex: 1 }}>{docFile.name}</span>
                        <button className="btn btn-ghost btn-sm" style={{ fontSize: 11, color: "var(--d-danger-fg, #dc2626)" }} onClick={() => setDocFile(null)}>✕</button>
                      </div>
                    )}
                  </div>
                  <div className="form-group">
                    <label className="form-label">Category</label>
                    <select className="form-select" value={docCategory} onChange={(e) => setDocCategory(e.target.value)}>
                      {["General","Medical","Legal","Intake","Adoption","Vaccination","Photo","Other"].map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Notes</label>
                    <input className="form-input" value={docNotes} onChange={(e) => setDocNotes(e.target.value)} placeholder="Optional notes…" />
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn btn-primary btn-sm" onClick={handleUploadDoc} disabled={docUploading || !docFile}>
                    {docUploading ? "Uploading…" : "Upload"}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => { setShowDocUpload(false); setDocFile(null); }}>Cancel</button>
                </div>
              </div>
            )}
            {docs.length === 0 ? (
              <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No documents attached</div>
            ) : (
              <table className="data-table">
                <thead><tr><th>File</th><th>Category</th><th>Notes</th><th>Uploaded</th><th></th></tr></thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <button
                          type="button"
                          onClick={async () => {
                            const path = extractStoragePath("documents", d.file_url);
                            const url = path ? await signStaffFileUrl("documents", path) : null;
                            if (url) window.open(url, "_blank", "noopener,noreferrer");
                            else alert("Could not open this file. Your session may have expired — try signing in again.");
                          }}
                          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: "var(--teal)", fontWeight: 600, fontSize: 13, textDecoration: "underline", font: "inherit" }}
                        >
                          📄 {d.file_name}
                        </button>
                        {d.file_size && <span style={{ color: "var(--text-muted)", fontSize: 11, marginLeft: 6 }}>({Math.round(d.file_size / 1024)}KB)</span>}
                      </td>
                      <td><span className="badge" style={{ background: "var(--d-purple-bg, #ede9fe)", color: "var(--d-purple-fg, #7c3aed)" }}>{d.category || "General"}</span></td>
                      <td style={{ fontSize: 12, color: "var(--text-secondary)" }}>{d.notes || "—"}</td>
                      <td style={{ fontSize: 11, color: "var(--text-muted)" }}>{d.created_at ? new Date(d.created_at).toLocaleDateString() : "—"}</td>
                      <td>
                        <button className="btn btn-ghost btn-sm" style={{ color: "var(--d-danger-fg, #dc2626)", fontSize: 11 }} onClick={() => handleDeleteDoc(d)}>🗑</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CollapsibleSection>

          {/* Euthanasia record */}
          {animal.euthanasia && (
            <CollapsibleSection title="Euthanasia Record" color="#dc2626">
              <div className="grid-2" style={{ fontSize: 13 }}>
                <div><span style={{ color: "var(--text-secondary)" }}>Date:</span> {(animal.euthanasia as any).date}</div>
                <div><span style={{ color: "var(--text-secondary)" }}>Drug:</span> {(animal.euthanasia as any).drug}</div>
                <div><span style={{ color: "var(--text-secondary)" }}>Reason:</span> {(animal.euthanasia as any).reason}</div>
                <div><span style={{ color: "var(--text-secondary)" }}>Dosage:</span> {(animal.euthanasia as any).dosage}</div>
                <div><span style={{ color: "var(--text-secondary)" }}>Performed By:</span> {(animal.euthanasia as any).performed_by}</div>
                <div><span style={{ color: "var(--text-secondary)" }}>Witness:</span> {(animal.euthanasia as any).witness}</div>
              </div>
            </CollapsibleSection>
          )}

          {/* Forms section */}
          <CollapsibleSection title={`Forms (${animalForms.length})`} color="#0f766e">
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
              <GenerateFormButton
                size="sm"
                label="Generate Form"
                prefill={{
                  animal_id: animal.id,
                  animal_name: animal.name,
                  animal_species: animal.species,
                  animal_breed: animal.breed,
                  animal_color: animal.color,
                  animal_sex: animal.sex,
                  animal_age: animal.age,
                  animal_fixed: animal.fixed,
                } as FormPreFill}
                onSaved={(form) => setAnimalForms((prev) => [form, ...prev])}
              />
            </div>
            {animalForms.length === 0 ? (
              <div className="empty-state">No forms linked to this animal yet.</div>
            ) : (
              <table className="data-table">
                <thead><tr><th>Type</th><th>Summary</th><th>Officer</th><th>Date</th><th></th></tr></thead>
                <tbody>
                  {animalForms.map((f) => (
                    <tr key={f.id}>
                      <td><span className="badge" style={{ background: "var(--d-teal-bg, #f0fdfa)", color: "var(--d-teal-fg, #0f766e)" }}>{f.form_type.replace(/_/g, " ")}</span></td>
                      <td style={{ fontSize: 12, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {(f.form_data as Record<string, unknown>).printed_name as string ||
                          [(f.form_data as Record<string, unknown>).adopter_first, (f.form_data as Record<string, unknown>).adopter_last].filter(Boolean).join(" ") ||
                          (f.form_data as Record<string, unknown>).foster_name as string || "—"}
                      </td>
                      <td style={{ fontSize: 12 }}>{f.officer || f.created_by || "—"}</td>
                      <td style={{ fontSize: 12 }}>{f.created_at ? formatDate(f.created_at) : "—"}</td>
                      <td><ReprintFormButton form={f} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CollapsibleSection>

          {/* Departure Receipts */}
          <CollapsibleSection title={`Receipts & Departure Records (${departureReceipts.length + adoptionRecords.length})`} color="#7c3aed">
            {departureReceipts.length === 0 && adoptionRecords.length === 0 ? (
              <div className="empty-state">No receipts yet. Receipts are auto-generated when an animal leaves the shelter.</div>
            ) : (
              <>
                {departureReceipts.length > 0 && (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Receipt #</th>
                        <th>Type</th>
                        <th>Date</th>
                        <th>Person</th>
                        <th style={{ textAlign: "right" }}>Fees</th>
                        <th>Officer</th>
                        <th style={{ width: 100 }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {departureReceipts.map((r) => (
                        <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => { setViewingReceipt(r); setViewingReceiptIsFresh(false); }}>
                          <td style={{ fontFamily: "monospace", fontSize: 12, fontWeight: 700 }}>{r.receipt_number}</td>
                          <td>
                            <span className="pill" style={{ fontSize: 11, background: "var(--d-purple-bg, #ede9fe)", color: "var(--d-purple-fg, #7c3aed)", padding: "2px 8px", borderRadius: 10, fontWeight: 600 }}>
                              {r.departure_type}
                            </span>
                          </td>
                          <td style={{ fontSize: 12 }}>{r.departure_date ? new Date(r.departure_date).toLocaleDateString() : "—"}</td>
                          <td style={{ fontSize: 12 }}>{r.person_name || "—"}</td>
                          <td style={{ fontSize: 12, textAlign: "right", fontFamily: "monospace" }}>
                            {r.total_fees > 0 ? `$${r.total_fees.toFixed(2)}` : "—"}
                          </td>
                          <td style={{ fontSize: 12 }}>{r.officer_name || "—"}</td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: "flex", gap: 6 }}>
                              <button className="btn btn-secondary btn-sm" style={{ fontSize: 12, padding: "4px 10px" }} onClick={() => { setViewingReceipt(r); setViewingReceiptIsFresh(false); }}>
                                👁 View
                              </button>
                              {r.departure_type === "Adoption" ? (
                                <ReprintReceiptButton receipt={r} className="btn btn-primary btn-sm" style={{ fontSize: 12, padding: "4px 10px", background: "var(--d-purple-fill, #7c3aed)", borderColor: "var(--d-purple-edge, #7c3aed)" }} />
                              ) : (
                                <button className="btn btn-primary btn-sm" style={{ fontSize: 12, padding: "4px 10px", background: "var(--d-purple-fill, #7c3aed)", borderColor: "var(--d-purple-edge, #7c3aed)" }} onClick={() => printDepartureReceipt(r)}>
                                  🖨 Print
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {adoptionRecords.length > 0 && (
                  <div style={{ marginTop: departureReceipts.length > 0 ? 16 : 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--d-purple-fg, #7c3aed)", marginBottom: 6 }}>
                      Adoption Records
                    </div>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th>Adopter</th>
                          <th>Date</th>
                          <th>Notes</th>
                          <th>Receipt</th>
                        </tr>
                      </thead>
                      <tbody>
                        {adoptionRecords.map((a) => {
                          const linked = departureReceipts.find(
                            (r) => r.departure_type === "Adoption" &&
                              r.departure_date &&
                              new Date(r.departure_date).toDateString() === new Date(a.adoption_date).toDateString()
                          );
                          return (
                            <tr key={a.id}>
                              <td style={{ fontFamily: "monospace", fontSize: 11 }}>{a.id}</td>
                              <td style={{ fontSize: 12 }}>{a.adopter_name}</td>
                              <td style={{ fontSize: 12 }}>{a.adoption_date ? new Date(a.adoption_date).toLocaleDateString() : "—"}</td>
                              <td style={{ fontSize: 12, color: "var(--text-muted)" }}>{a.notes || "—"}</td>
                              <td onClick={(e) => e.stopPropagation()}>
                                {linked ? (
                                  <div style={{ display: "flex", gap: 6 }}>
                                    <button className="btn btn-secondary btn-sm" style={{ fontSize: 12, padding: "4px 10px" }} onClick={() => { setViewingReceipt(linked); setViewingReceiptIsFresh(false); }}>
                                      👁 View
                                    </button>
                                    <ReprintReceiptButton receipt={linked} className="btn btn-primary btn-sm" style={{ fontSize: 12, padding: "4px 10px", background: "var(--d-purple-fill, #7c3aed)", borderColor: "var(--d-purple-edge, #7c3aed)" }} />
                                  </div>
                                ) : (
                                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>No receipt</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </CollapsibleSection>

          <CollapsibleSection title={`Transfer History (${animalTransfers.length})`} color="#0f2942">
            {animalTransfers.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "8px 0" }}>No transfer history for this animal.</div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Receipt #</th>
                      <th>Date</th>
                      <th>Receiving Agency</th>
                      <th>Officer</th>
                      <th style={{ width: 130 }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {animalTransfers.map((t) => (
                      <tr key={t.id}>
                        <td style={{ fontFamily: "monospace", fontSize: 12, fontWeight: 700 }}>{t.transfer_number}</td>
                        <td style={{ fontSize: 12 }}>{formatDate(t.date)}</td>
                        <td style={{ fontSize: 12 }}>{t.rescue_group_name || "—"}</td>
                        <td style={{ fontSize: 12 }}>{t.officer || "—"}</td>
                        <td>
                          {t.agency_info_snapshot ? (
                            <button
                              className="btn btn-ghost btn-sm"
                              onClick={() => {
                                const grp = (safeJsonObject(t.agency_info_snapshot) || t.agency_info_snapshot) as unknown as RescueGroup;
                                type SnapAnimal = Animal & { medical_records?: MedicalRecord[] };
                                const raw = safeJsonArray(t.animal_info_snapshot) as unknown as SnapAnimal[];
                                const snapAnimals: Animal[] = raw.map(({ medical_records: _mr, ...a }) => a as Animal);
                                const medMap: Record<string, MedicalRecord[]> = {};
                                raw.forEach((a) => { if (a.id && a.medical_records) medMap[a.id] = a.medical_records; });
                                printTransferReceipt(t, grp, snapAnimals, medMap);
                              }}
                            >
                              🖨 Print Receipt
                            </button>
                          ) : (
                            <span style={{ fontSize: 11, color: "var(--text-muted)", fontStyle: "italic" }}>No receipt data</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CollapsibleSection>

          {/* ── Dispatch Calls ── */}
          <CollapsibleSection title={`Dispatch Calls (${animalCalls.length})`} color="#0f2942" defaultOpen={false}>
            {animalCalls.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "8px 0" }}>This animal hasn&apos;t been linked to any dispatch calls.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {animalCalls.map((link) => {
                  const c = link.call;
                  const dispositionLine = (c?.response_notes || "").split("\n").find((l) => l.startsWith("Disposition:"));
                  const disposition = dispositionLine ? dispositionLine.slice(12).trim() : "";
                  const officerNames = ((c?.assigned_officers || []) as { name: string }[]).map((o) => o.name).join(", ");
                  return (
                    <div key={link.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "10px 14px" }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 4 }}>
                        <span style={{ fontFamily: "monospace", fontWeight: 700, fontSize: 12, color: "var(--teal)" }}>{link.dispatch_call_id}</span>
                        <span style={{ fontWeight: 700, fontSize: 13 }}>{c?.type || "—"}</span>
                        <span className="badge" style={{ fontSize: 10, background: "var(--d-info-bg, #e0f2fe)", color: "var(--d-info-fg, #0369a1)" }}>{link.role}</span>
                        {c?.status && <span className="badge" style={{ fontSize: 10 }}>{c.status}</span>}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>
                        {c?.date_reported ? formatDate(c.date_reported) : "—"} · {[c?.address, c?.city].filter(Boolean).join(", ") || "No address on file"}
                      </div>
                      {officerNames && <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>Officer(s): {officerNames}</div>}
                      {disposition && <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>Disposition: {disposition}</div>}
                      {link.notes && <div style={{ fontSize: 12, fontStyle: "italic", color: "var(--text-secondary)", marginBottom: 4 }}>&ldquo;{link.notes}&rdquo;</div>}
                      <a href={`/dispatch/${link.dispatch_call_id}`} className="btn btn-ghost btn-sm" style={{ fontSize: 11, marginTop: 4 }}>View Call →</a>
                    </div>
                  );
                })}
              </div>
            )}
          </CollapsibleSection>

          {/* ── Citations ── */}
          <CollapsibleSection title={`Citations (${animalCitations.length})`} color="#0f2942" defaultOpen={false}>
            {animalCitations.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "8px 0" }}>This animal hasn&apos;t been named on any citations.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {animalCitations.map((c) => (
                  <div key={c.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "10px 14px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 4 }}>
                      <span style={{ fontFamily: "monospace", fontWeight: 700, fontSize: 12, color: "var(--teal)" }}>{c.citation_number}</span>
                      <span className="badge" style={{ fontSize: 10 }}>{c.status || "Issued"}</span>
                      {c.date && <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{formatDate(c.date)}</span>}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>
                      Violator: {c.violator_name || "—"}{c.violations && c.violations.length > 0 ? ` · ${c.violations.map((v) => v.code).join(", ")}` : ""}
                    </div>
                    {c.animal_desc && <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 4 }}>{c.animal_desc}</div>}
                    <a href={`/citations?id=${c.id}`} className="btn btn-ghost btn-sm" style={{ fontSize: 11, marginTop: 4 }}>View Citation →</a>
                  </div>
                ))}
              </div>
            )}
          </CollapsibleSection>

          {/* ── Pet License ── */}
          <CollapsibleSection title={`🪪 Pet License${animalLicenses.length ? ` (${animalLicenses.length})` : ""}`} color="#0f2942" defaultOpen={false}>
            {animalLicenses.length === 0 ? (
              <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "8px 0" }}>
                No license on file for this animal.{" "}
                <a href="/pet-licenses" style={{ color: "var(--teal)", fontWeight: 700 }}>Manage licenses →</a>
              </div>
            ) : animalLicenses.map((lic) => {
              const exp = lic.expiration_date ? new Date(`${lic.expiration_date}T00:00:00`) : null;
              const expired = exp && exp < new Date();
              const expiring = exp && !expired && (exp.getTime() - Date.now()) / 86400000 <= 30;
              return (
                <div key={lic.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border-light)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontWeight: 700, fontSize: 14, fontFamily: "monospace" }}>{lic.license_number}</span>
                    <span className="pill" style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: expired ? "var(--d-danger-bg, #fee2e2)" : expiring ? "var(--d-warning-bg, #fef3c7)" : "var(--d-success-bg, #dcfce7)", color: expired ? "var(--d-danger-fg, #b91c1c)" : expiring ? "var(--d-orange-fg, #92400e)" : "var(--d-success-fg, #15803d)" }}>
                      {expired ? "Expired" : expiring ? "Expiring Soon" : "Active"}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                    {lic.issuing_authority} · Owner: {lic.owner_name ?? "—"}
                    {lic.expiration_date && ` · Expires: ${lic.expiration_date}`}
                    {lic.rabies_tag && ` · Rabies: ${lic.rabies_tag}`}
                  </div>
                </div>
              );
            })}
            <div style={{ marginTop: 10 }}>
              <a href="/pet-licenses" className="btn btn-ghost btn-sm" style={{ fontSize: 12 }}>🪪 Manage licenses →</a>
            </div>
          </CollapsibleSection>

          {/* ── Public Website Profile ── */}
          <CollapsibleSection title="🌐 Public Website Profile" color="#1a8a8a" defaultOpen={false}>
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

              {/* Toggle */}
              <div style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                padding: "14px 16px", borderRadius: 10,
                background: animal.show_on_website ? "var(--d-success-bg, #dcfce7)" : "var(--d-surface-alt, #f1f5f9)",
                border: `1px solid ${animal.show_on_website ? "var(--d-success-edge, #86efac)" : "var(--d-border, #e2e8f0)"}`,
              }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14, color: animal.show_on_website ? "var(--d-success-fg, #166534)" : "var(--d-text-secondary, #374151)" }}>
                    {animal.show_on_website ? "✅ Showing on Public Website" : "⬜ Hidden from Public Website"}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--d-text-muted, #64748b)", marginTop: 2 }}>
                    {animal.show_on_website
                      ? "Visible at /available-animals — toggle off to hide"
                      : "Toggle on to list this animal for adoption on the public page"}
                  </div>
                </div>
                <button
                  onClick={() => save({ show_on_website: !animal.show_on_website })}
                  style={{
                    width: 52, height: 28, borderRadius: 14, border: "none", cursor: "pointer", flexShrink: 0,
                    background: animal.show_on_website ? "var(--d-success-fill, #16a34a)" : "var(--d-neutral-bg, #cbd5e1)",
                    position: "relative", transition: "background 0.2s",
                  }}
                  aria-label="Toggle public website visibility"
                >
                  <span style={{
                    position: "absolute", top: 3, left: animal.show_on_website ? 27 : 3,
                    width: 22, height: 22, borderRadius: 11, background: "var(--d-surface, #fff)",
                    boxShadow: "0 1px 3px rgba(0,0,0,0.2)", transition: "left 0.2s",
                    display: "block",
                  }} />
                </button>
              </div>

              {animal.show_on_website && (
                <div style={{ padding: "8px 12px", background: "var(--d-warning-bg, #fef3c7)", borderRadius: 8, border: "1px solid var(--d-warning-edge, #fcd34d)", fontSize: 12, color: "var(--d-orange-fg, #92400e)" }}>
                  ⚡ Automatically hidden when status changes to Adopted, Transferred, Euthanized, or Redeemed
                </div>
              )}

              {/* Preview link */}
              <div>
                <a
                  href={`/available-animals/${animal.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 16px", background: "var(--d-navy-fill, #0f2942)", color: "#fff", borderRadius: 8, fontSize: 13, fontWeight: 700, textDecoration: "none" }}
                >
                  👁 Preview Public Page
                </a>
                <span style={{ marginLeft: 10, fontSize: 12, color: "var(--text-secondary)" }}>Opens in new tab</span>
              </div>

              {/* Public Bio */}
              <div className="form-group">
                <label className="form-label">Public Bio / Description</label>
                <textarea
                  className="form-input"
                  rows={4}
                  defaultValue={animal.public_bio || ""}
                  placeholder={`Write a friendly description for potential adopters of ${animal.name}…`}
                  onBlur={(e) => { if (e.target.value !== (animal.public_bio || "")) save({ public_bio: e.target.value || undefined }); }}
                  style={{ resize: "vertical", fontFamily: "inherit" }}
                />
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                  Shown on the public adoption page as &ldquo;About {animal.name}&rdquo;
                </div>
              </div>

              {/* Public Photos */}
              <div>
                <div style={{ fontWeight: 700, fontSize: 13, color: "var(--text)", marginBottom: 10 }}>
                  Public Photos
                  {safeArray(animal.photo_urls).length > 0 && (
                    <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: "var(--text-secondary)" }}>
                      {safeArray(animal.photo_urls).length} photo{safeArray(animal.photo_urls).length !== 1 ? "s" : ""}
                      {animal.featured_photo_url && " · ⭐ featured set"}
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
                  {safeArray(animal.photo_urls).map((url, i) => {
                    const isFeatured = animal.featured_photo_url === url;
                    return (
                      <div key={i} style={{ position: "relative", width: 90, height: 90, flexShrink: 0 }}>
                        <img
                          src={url}
                          alt=""
                          style={{
                            width: "100%", height: "100%", objectFit: "cover", borderRadius: 8,
                            border: isFeatured ? "3px solid var(--d-teal-edge, #1a8a8a)" : "2px solid var(--border)",
                            display: "block",
                          }}
                        />
                        {isFeatured && (
                          <span style={{ position: "absolute", bottom: 4, left: 4, background: "var(--d-teal-fill, #1a8a8a)", color: "#fff", fontSize: 9, fontWeight: 800, padding: "2px 5px", borderRadius: 4, letterSpacing: "0.04em" }}>
                            FEATURED
                          </span>
                        )}
                        <button
                          title="Set as featured card photo"
                          onClick={() => save({ featured_photo_url: url })}
                          style={{ position: "absolute", top: 3, left: 3, background: "rgba(0,0,0,0.55)", border: "none", borderRadius: 4, color: "#fff", fontSize: 11, width: 22, height: 22, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
                        >
                          ⭐
                        </button>
                        <button
                          title="Remove photo"
                          onClick={() => {
                            const existing = safeArray(animal.photo_urls);
                            const next = existing.filter((u) => u !== url);
                            const updates: Partial<Animal> = { photo_urls: next };
                            if (animal.featured_photo_url === url) updates.featured_photo_url = next[0] ?? undefined;
                            save(updates);
                          }}
                          style={{ position: "absolute", top: 3, right: 3, background: "rgba(220,38,38,0.8)", border: "none", borderRadius: 4, color: "#fff", fontSize: 11, width: 22, height: 22, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}

                  {/* Upload button */}
                  <label style={{
                    width: 90, height: 90, border: "2px dashed var(--border)",
                    borderRadius: 8, display: "flex", flexDirection: "column",
                    alignItems: "center", justifyContent: "center",
                    cursor: pubPhotoUploading ? "wait" : "pointer",
                    background: "var(--bg-alt)", color: "var(--text-secondary)",
                    fontSize: 11, gap: 4, flexShrink: 0,
                    opacity: pubPhotoUploading ? "var(--d-fade, 0.6)" : 1,
                    transition: "opacity 0.15s",
                  }}>
                    <span style={{ fontSize: 22 }}>{pubPhotoUploading ? "⏳" : "📷"}</span>
                    <span style={{ fontWeight: 600 }}>{pubPhotoUploading ? "Uploading…" : "Add Photo"}</span>
                    <input type="file" accept="image/*,image/heic,image/heif" multiple style={{ display: "none" }} onChange={handlePublicPhotoUpload} disabled={pubPhotoUploading} />
                  </label>
                </div>

                <DragDropUpload
                  onFiles={handleGalleryPhotoDrop}
                  accept="image/jpeg,image/png,image/gif,image/webp,image/heic,image/heif"
                  multiple
                  maxSizeMB={10}
                  compact
                  disabled={pubPhotoUploading}
                  label="Drop photos here to add to gallery"
                />
                <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.6, marginTop: 6 }}>
                  Click ⭐ to set as featured. Drag &amp; drop multiple photos to add them to the gallery.
                </div>
              </div>

            </div>
          </CollapsibleSection>

        </div>
      </div>

      {/* Kennel Move Modal */}
      {showKennelMove && (
        <div className="modal-overlay" onClick={() => setShowKennelMove(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 360 }}>
            <div className="modal-header">
              <span className="modal-title">Move to Kennel</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowKennelMove(false)}>✕</button>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 12 }}>
                Current: <strong>{animal.kennel || "Unassigned"}</strong>
              </p>
              <div className="form-group">
                <label className="form-label">Destination Kennel</label>
                <select className="form-select" value={newKennel} onChange={(e) => setNewKennel(e.target.value)}>
                  <option value="">— Select destination —</option>
                  <option value="Unassigned">Unassigned</option>
                  {kennelLabels.length === 0
                    ? <option value="" disabled>No kennels configured — see Kennel page</option>
                    : kennelLabels.map((k) => <option key={k}>{k}</option>)
                  }
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary btn-sm" onClick={() => setShowKennelMove(false)}>Cancel</button>
              <button className="btn btn-primary btn-sm" onClick={handleKennelMove} disabled={!newKennel}>Move</button>
            </div>
          </div>
        </div>
      )}

      {/* Crop Photo Modal */}
      {showCropModal && animal.photo_url && (
        <CropPhotoModal
          photoUrl={animal.photo_url}
          animalId={animal.id}
          animalName={animal.name}
          onSave={(newUrl) => {
            save({ photo_url: newUrl });
            setShowCropModal(false);
          }}
          onClose={() => setShowCropModal(false)}
        />
      )}

      {/* Hold Modal */}
      {showHoldModal && (
        <HoldModal
          animalName={animal.name}
          onSave={async (data: HoldData) => {
            const parts = [`🔒 ${data.hold_type}\nStart: ${data.hold_start_date}${data.hold_end_date ? `\nEnd: ${data.hold_end_date}` : ""}\nPlaced by: ${data.hold_placed_by}\n\n${data.hold_reason}`];
            if (data.hold_adopter_info) parts.push(`\n\nAdopter: ${data.hold_adopter_info.first_name} ${data.hold_adopter_info.last_name}\nPhone: ${data.hold_adopter_info.phone}${data.hold_adopter_info.email ? `\nEmail: ${data.hold_adopter_info.email}` : ""}`);
            if (data.hold_rescue_info?.rescue_name) parts.push(`\n\nRescue: ${data.hold_rescue_info.rescue_name}\nContact: ${data.hold_rescue_info.contact_person} ${data.hold_rescue_info.contact_phone}`);
            if (data.hold_legal_info?.case_number) parts.push(`\n\nCase #: ${data.hold_legal_info.case_number}\nAuthority: ${data.hold_legal_info.issuing_authority}`);
            await addAnimalNoteOrKeep(animal.id, parts.join(""), "hold", true);
            await save({
              status: "Hold",
              sub_status: data.hold_type,
              hold_type: data.hold_type,
              hold_start_date: data.hold_start_date,
              hold_end_date: data.hold_end_date || null,
              hold_reason: data.hold_reason,
              hold_placed_by: data.hold_placed_by,
              hold_adopter_info: data.hold_adopter_info as unknown as Animal["hold_adopter_info"],
              hold_rescue_info: data.hold_rescue_info as unknown as Animal["hold_rescue_info"],
              hold_legal_info: data.hold_legal_info as unknown as Animal["hold_legal_info"],
            } as Partial<Animal>);
            setShowHoldModal(false);
          }}
          onClose={() => setShowHoldModal(false)}
        />
      )}

      {/* Hold popup alert */}
      {animal.status === "Hold" && animal.hold_type && !holdDismissed && (
        <div className="modal-overlay" style={{ zIndex: 9998 }}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header" style={{ background: bgColor({ "Adoption Hold": "#0d9488", "Stray Hold": "#2563eb", "Legal Hold": "#dc2626", "Medical Hold": "#f59e0b", "Rescue Hold": "#7c3aed", "Owner Hold": "#ca8a04" }[animal.hold_type] || "#475569"), color: "#fff" }}>
              <span className="modal-title" style={{ color: "#fff" }}>
                {{"Adoption Hold":"🤝","Stray Hold":"⏳","Legal Hold":"⚖️","Medical Hold":"🏥","Rescue Hold":"🚐","Owner Hold":"👤"}[animal.hold_type] || "🔒"} {animal.hold_type} — {animal.name}
              </span>
            </div>
            <div className="modal-body">
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Hold dates</div>
                <div style={{ fontWeight: 700 }}>{animal.hold_start_date || "—"}{animal.hold_end_date ? ` → ${animal.hold_end_date}` : ""}</div>
                {animal.hold_end_date && (() => {
                  const days = Math.ceil((new Date(animal.hold_end_date).getTime() - Date.now()) / 86400000);
                  return <div style={{ fontWeight: 800, fontSize: 14, color: days <= 0 ? "var(--d-danger-fg, #dc2626)" : days <= 3 ? "var(--d-warning-fg, #f59e0b)" : "var(--d-success-fg, #15803d)", marginTop: 4 }}>{days <= 0 ? `Expired ${Math.abs(days)} day${Math.abs(days) !== 1 ? "s" : ""} ago` : `${days} day${days !== 1 ? "s" : ""} remaining`}</div>;
                })()}
              </div>
              {animal.hold_reason && <div style={{ marginBottom: 10, fontSize: 13, padding: "8px 12px", background: "var(--d-surface-alt, #f8fafc)", borderRadius: 6 }}>{animal.hold_reason}</div>}
              {animal.hold_placed_by && <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 10 }}>Placed by: {animal.hold_placed_by}</div>}
              {!!(animal.hold_adopter_info && (animal.hold_adopter_info as Record<string,unknown>).first_name) && (
                <div style={{ background: "var(--d-teal-bg, #f0fdfa)", border: "1px solid var(--d-teal-edge, #99f6e4)", borderRadius: 8, padding: 12, marginBottom: 10 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: "var(--d-teal-fg, #0d9488)", marginBottom: 6 }}>🤝 Interested Adopter</div>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{String((animal.hold_adopter_info as Record<string,unknown>).first_name)} {String((animal.hold_adopter_info as Record<string,unknown>).last_name)}</div>
                  <div style={{ fontSize: 13 }}>📞 {String((animal.hold_adopter_info as Record<string,unknown>).phone)}</div>
                  {!!(animal.hold_adopter_info as Record<string,unknown>).email && <div style={{ fontSize: 13 }}>📧 {String((animal.hold_adopter_info as Record<string,unknown>).email)}</div>}
                </div>
              )}
              {!!(animal.hold_rescue_info && (animal.hold_rescue_info as Record<string,unknown>).rescue_name) && (
                <div style={{ background: "var(--d-purple-bg, #f5f3ff)", border: "1px solid var(--d-purple-edge, #c4b5fd)", borderRadius: 8, padding: 12, marginBottom: 10 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: "var(--d-purple-fg, #7c3aed)", marginBottom: 6 }}>🚐 Rescue Group</div>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{String((animal.hold_rescue_info as Record<string,unknown>).rescue_name)}</div>
                </div>
              )}
              {!!(animal.hold_legal_info && (animal.hold_legal_info as Record<string,unknown>).case_number) && (
                <div style={{ background: "var(--d-danger-bg, #fef2f2)", border: "1px solid var(--d-danger-edge, #fca5a5)", borderRadius: 8, padding: 12, marginBottom: 10 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: "var(--d-danger-fg, #dc2626)", marginBottom: 6 }}>⚖️ Legal Hold</div>
                  <div style={{ fontSize: 13 }}>Case #: <strong>{String((animal.hold_legal_info as Record<string,unknown>).case_number)}</strong></div>
                </div>
              )}
            </div>
            <div className="modal-footer" style={{ textAlign: "center" }}>
              <button className="btn btn-primary" onClick={() => setHoldDismissed(true)}>Acknowledge &amp; View Record</button>
            </div>
          </div>
        </div>
      )}

      {/* Link Person Modal */}
      {showLinkPerson && (
        <LinkPersonModal
          animalId={animal.id}
          animalName={animal.name}
          people={people}
          existingPersonIds={linkedPeople.map((lp) => lp.person_id)}
          onLinked={({ person, role }) => {
            setLinkedPeople((prev) => [...prev, { animal_id: animal.id, person_id: person.id, role, person }]);
            setShowLinkPerson(false);
          }}
          onClose={() => setShowLinkPerson(false)}
        />
      )}

      {/* Died in Care Modal */}
      {showDiedInCare && (
        <DiedInCareModal
          animalName={animal.name}
          onSave={async (data: DiedInCareData) => {
            setSaveError("");
            const updates = buildDeathUpdate(data, getCurrentUserName(), new Date());
            // One update. If it fails, nothing else is written and the form stays open.
            const updated = await updateAnimal(animal.id, updates);
            setAnimal(updated);
            onUpdate(updated);
            setShowDiedInCare(false);
            await recordKennelMove(null);
            await addAnimalNoteOrKeep(animal.id, deathNoteText(updates), "died_in_care", true);
            fetchAnimalNotes(animal.id).then((n) => setNotes(n as typeof notes)).catch((e) => setNotesLoadError(errorMessage(e)));
            try {
              const receipt = await createDepartureReceipt(buildDepartureReceiptPayload(updated, {
                departureType: departureTypeLabel(updated.status),
                officerName: getCurrentUserName(),
                officerId: getCurrentUserId() || undefined,
              }));
              setDepartureReceipts((prev) => [receipt, ...prev]);
              setPendingReceipt(receipt);
            } catch (e) {
              setSaveError((prev) => [prev, `The death was recorded, but its departure receipt was NOT created: ${errorMessage(e)}`].filter(Boolean).join(" "));
            }
          }}
          onClose={() => setShowDiedInCare(false)}
        />
      )}

      {/* Medical Edit Modal */}
      {editMedRecord && (
        <MedicalEditModal
          record={editMedRecord}
          onSave={(updated) => {
            setMedRecords((prev) => prev.map((m) => m.id === updated.id ? updated : m));
            setEditMedRecord(null);
          }}
          onDelete={(id) => {
            setMedRecords((prev) => prev.filter((m) => m.id !== id));
            setEditMedRecord(null);
          }}
          onClose={() => setEditMedRecord(null)}
        />
      )}

      {/* Return Animal Modal */}
      {showReturnModal && (
        <ReturnAnimalModal
          animal={animal}
          onSuccess={(updated) => { setAnimal(updated); onUpdate(updated); setShowReturnModal(false); }}
          onClose={() => setShowReturnModal(false)}
        />
      )}

      {showAdoptionModal && (
        <AdoptionFromDetailModal
          animal={animal}
          people={people}
          onSuccess={(updated: Animal, _info: AdoptionReceiptInfo, receipt: DepartureReceipt) => {
            setAnimal(updated);
            onUpdate(updated);
            setShowAdoptionModal(false);
            setDepartureReceipts((prev) => [receipt, ...prev]);
            // Receipt window already opened by modal — show View popup as fallback
            setPendingReceipt(receipt);
          }}
          onClose={() => setShowAdoptionModal(false)}
        />
      )}

      {showRedemptionWizard && (
        <RedemptionWizard
          animal={animal}
          onComplete={(updated: Animal, info: RedemptionReceiptInfo) => {
            setAnimal(updated);
            onUpdate(updated);
            setShowRedemptionWizard(false);
            const cu = getCurrentUser();
            const officerName = cu ? `${cu.firstName || cu.first_name || ""} ${cu.lastName || cu.last_name || ""}`.trim() || cu.username : "";
            const payload = buildDepartureReceiptPayload(updated, {
              departureType: "Owner Redemption",
              person: info.ownerPerson,
              personName: info.ownerName,
              fees: info.fees,
              totalFees: info.totalFees,
              paymentMethod: info.paymentMethod,
              conditions: info.conditions,
              officerName,
              officerId: cu?.id,
            });
            createDepartureReceipt(payload).then((r) => {
              setDepartureReceipts((prev) => [r, ...prev]);
              setPendingReceipt(r);
            }).catch(console.error);
          }}
          onClose={() => setShowRedemptionWizard(false)}
        />
      )}

      {/* Receipt Preview Modal */}
      {viewingReceipt && (
        <ReceiptPreviewModal
          receipt={viewingReceipt}
          onClose={() => { setViewingReceipt(null); setViewingReceiptIsFresh(false); }}
          onPrint={() => {
            if (viewingReceiptIsFresh) { printDepartureReceipt(viewingReceipt); setViewingReceiptIsFresh(false); return; }
            if (viewingReceipt.departure_type === "Adoption") reprintAdoptionReceipt(viewingReceipt);
            else printDepartureReceipt(viewingReceipt);
          }}
        />
      )}

      {/* Departure Receipt — "Print now?" popup */}
      {pendingReceipt && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 9100, display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setPendingReceipt(null)}>
          <div style={{ background: "var(--surface)", borderRadius: 12, padding: 0, width: 420, boxShadow: "0 12px 40px rgba(0,0,0,.25)", overflow: "hidden" }}
            onClick={(e) => e.stopPropagation()}>
            <div style={{ background: "var(--d-purple-fill, #7c3aed)", color: "#fff", padding: "14px 20px", display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 20 }}>🧾</span>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>Departure Receipt Generated</div>
                <div style={{ fontSize: 12, opacity: 0.85 }}>{pendingReceipt.receipt_number} · {pendingReceipt.departure_type}</div>
              </div>
            </div>
            <div style={{ padding: "18px 20px" }}>
              <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 16px" }}>
                A departure receipt has been automatically created for <strong>{animal.name}</strong>. Would you like to print it now?
              </p>
              <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                <button className="btn btn-secondary btn-sm" onClick={() => setPendingReceipt(null)}>Close</button>
                <button className="btn btn-secondary btn-sm"
                  onClick={() => { setViewingReceipt(pendingReceipt); setViewingReceiptIsFresh(true); setPendingReceipt(null); }}>
                  👁 View Receipt
                </button>
                <button className="btn btn-primary btn-sm" style={{ background: "var(--d-purple-fill, #7c3aed)", borderColor: "var(--d-purple-edge, #7c3aed)" }}
                  onClick={() => { printDepartureReceipt(pendingReceipt); setPendingReceipt(null); }}>
                  🖨 Print Now
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Euthanasia Form Modal */}
      {showEuthForm && (
        <div className="modal-overlay" onClick={() => setShowEuthForm(false)}>
          <div className="modal modal-lg" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header" style={{ borderLeft: "4px solid var(--d-danger-edge, #dc2626)" }}>
              <span className="modal-title" style={{ color: "var(--d-danger-fg, #dc2626)" }}>☠ Euthanasia Form</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowEuthForm(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="grid-2">
                <F label="Reason *"><select className="form-select" value={euthReason} onChange={(e) => { setEuthReason(e.target.value); setEuthOtherReason(""); }}>{EUTH_REASONS.map((r) => <option key={r}>{r}</option>)}</select></F>
                <F label="Drug"><select className="form-select" value={euthDrug} onChange={(e) => setEuthDrug(e.target.value)}>{EUTH_DRUGS.map((d) => <option key={d}>{d}</option>)}</select></F>
                <F label="Dosage"><input className="form-input" value={euthDose} onChange={(e) => setEuthDose(e.target.value)} placeholder="Amount" /></F>
                <F label="Unit"><select className="form-select" value={euthUnit} onChange={(e) => setEuthUnit(e.target.value)}>{["ml","cc","mg"].map((u) => <option key={u}>{u}</option>)}</select></F>
                <F label="Performed By (Vet)"><StaffSelect value={euthVet} onChange={setEuthVet} placeholder="— Select —" /></F>
                <F label="Date"><DateInput className="form-input" value={euthDate} onChange={(e) => setEuthDate(e.target.value)} /></F>
                <F label="Authorized By"><input className="form-input" value={euthAuthorizedBy} onChange={(e) => setEuthAuthorizedBy(e.target.value)} /></F>
                <F label="Witness"><input className="form-input" value={euthWitness} onChange={(e) => setEuthWitness(e.target.value)} /></F>
              </div>
              {euthReason === "Other" && (
                <F label="Specify Reason *">
                  <input
                    className="form-input"
                    value={euthOtherReason}
                    onChange={(e) => setEuthOtherReason(e.target.value)}
                    placeholder="Required — describe the reason for euthanasia"
                    style={{ borderColor: !euthOtherReason.trim() ? "var(--d-danger-edge, #fca5a5)" : undefined }}
                  />
                </F>
              )}
              <F label="Notes"><textarea className="form-textarea" value={euthNotes} onChange={(e) => setEuthNotes(e.target.value)} rows={2} /></F>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginTop: 12, padding: "10px 14px", background: "var(--d-danger-bg, #fee2e2)", borderRadius: 8, border: "1px solid var(--d-danger-edge, #fca5a5)" }}>
                <input type="checkbox" checked={euthApproved} onChange={(e) => setEuthApproved(e.target.checked)} />
                <span style={{ fontSize: 13, fontWeight: 700, color: "var(--d-danger-fg, #dc2626)" }}>I confirm this euthanasia is authorized and all information is accurate</span>
              </label>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowEuthForm(false)}>Cancel</button>
              <button className="btn btn-danger" onClick={handleEuthanize} disabled={!euthApproved || !euthVet || (euthReason === "Other" && !euthOtherReason.trim())}>Confirm Euthanasia</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
