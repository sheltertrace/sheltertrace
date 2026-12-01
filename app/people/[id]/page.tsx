"use client";
import { bg as bgColor, fg as fgColor } from "@/lib/tone";
import { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import AppShell from "@/components/layout/AppShell";
import PhotoIdThumb from "@/components/ui/PhotoIdThumb";
import CollapsibleSection from "@/components/ui/CollapsibleSection";
import {
  fetchPerson, updatePerson, addPersonNote, fetchPersonNotes, togglePersonNotePopup,
  uploadPersonPhotoId, uploadPersonPhotoIdBack, uploadPersonPhotoIdFromBlob, deletePersonPhotoId, fetchFormsByLinked,
  fetchAdoptionsByPerson, fetchReceiptsByPerson, fetchDepartureReceipts,
  fetchCallsForPerson, fetchCitationsByPerson, fetchLicensesByPerson,
  fetchAnimalsForPerson, unlinkAnimalFromPerson, type UpdateOf,
} from "@/lib/data";
import dynamic from "next/dynamic";
const CropIdPhotoModal = dynamic(() => import("@/components/ui/CropIdPhotoModal"), { ssr: false });
import LinkAnimalModal from "@/components/people/LinkAnimalModal";
import ReprintReceiptButton from "@/components/receipts/ReprintReceiptButton";
import type { Person, ShelterForm, FormPreFill, AdoptionRecord, Receipt, Citation, PetLicense, AnimalPerson, DepartureReceipt, DispatchCallPerson } from "@/lib/types";
import GenerateFormButton from "@/components/forms/GenerateFormButton";
import ReprintFormButton from "@/components/forms/ReprintFormButton";
import ScanLicenseButton from "@/components/ui/ScanLicenseButton";
import type { AamvaData } from "@/lib/parseAamva";
import { PERSON_ROLES } from "@/lib/constants";
import { errorMessage, formatDate, today, nowTime, genId, displayAge } from "@/lib/utils";
import DateInput from "@/components/ui/DateInput";

const HAIR_COLORS = ["", "Black", "Brown", "Dark Brown", "Light Brown", "Blonde", "Red", "Auburn", "Gray", "White", "Salt & Pepper", "Bald", "Other"];
const PERSON_EYE_COLORS = ["", "Brown", "Blue", "Green", "Hazel", "Gray", "Amber", "Other"];
const SEXES = ["", "Male", "Female", "Non-binary", "Other", "Unknown"];
const ID_TYPES = ["", "Driver's License", "State ID", "Passport", "Military ID", "Other"];
const NOTE_TYPES = ["General", "Complaint", "Follow-up", "Legal", "Administrative", "Adoption", "Foster", "Other"];

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="form-group">
      <label className="form-label">{label}</label>
      {children}
    </div>
  );
}

function calcAge(dob: string): string {
  const birth = new Date(dob);
  const now = new Date();
  const y = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  const adj = m < 0 || (m === 0 && now.getDate() < birth.getDate()) ? y - 1 : y;
  return `${adj} yrs`;
}

export default function PersonDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [person, setPerson] = useState<Person | null>(null);
  const [notes, setNotes] = useState<Array<{ id: string; text: string; type: string; date: string; time: string; popup?: boolean }>>([]);
  const [popupDismissed, setPopupDismissed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [adoptions, setAdoptions] = useState<AdoptionRecord[]>([]);
  const [adoptionReceipts, setAdoptionReceipts] = useState<DepartureReceipt[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [calls, setCalls] = useState<DispatchCallPerson[]>([]);
  const [citations, setCitations] = useState<Citation[]>([]);
  const [personLicenses, setPersonLicenses] = useState<PetLicense[]>([]);
  const [personForms, setPersonForms] = useState<ShelterForm[]>([]);
  const [linkedAnimals, setLinkedAnimals] = useState<AnimalPerson[]>([]);
  const [showLinkAnimal, setShowLinkAnimal] = useState(false);

  const [newNote, setNewNote] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [notesLoadError, setNotesLoadError] = useState("");
  const [noteType, setNoteType] = useState("General");
  const [notePopup, setNotePopup] = useState(false);
  const [scanKey, setScanKey] = useState(0);
  const [uploadingId, setUploadingId] = useState(false);
  const [uploadingIdBack, setUploadingIdBack] = useState(false);
  const [deletingId, setDeletingId] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(false);
  const [confirmDeleteIdBack, setConfirmDeleteIdBack] = useState(false);
  const [cropImageUrl, setCropImageUrl] = useState<string | null>(null);
  const [cropSide, setCropSide] = useState<"front" | "back">("front");
  const [cropOriginalFile, setCropOriginalFile] = useState<File | null>(null);

  const load = useCallback(async () => {
    try {
      const p = await fetchPerson(id);
      if (!p) { router.replace("/people"); return; }
      setPerson(p);
      setNotesLoadError("");
      const [n, forms, ads, adoptionRecs, recs, cls, cits, lics, anims] = await Promise.all([
        fetchPersonNotes(id).catch((e) => { setNotesLoadError(errorMessage(e)); return []; }),
        fetchFormsByLinked({ personId: id }),
        fetchAdoptionsByPerson(id),
        fetchDepartureReceipts({ personId: id, departureType: "Adoption" }),
        fetchReceiptsByPerson(id),
        fetchCallsForPerson(id),
        fetchCitationsByPerson(p.first_name, p.last_name),
        fetchLicensesByPerson(id),
        fetchAnimalsForPerson(id),
      ]);
      setNotes(n as typeof notes);
      setPersonForms(forms);
      setAdoptions(ads);
      setAdoptionReceipts(adoptionRecs);
      setReceipts(recs);
      setCalls(cls);
      setCitations(cits);
      setPersonLicenses(lics);
      setLinkedAnimals(anims);
    } catch { router.replace("/people"); } finally { setLoading(false); }
  }, [id, router]);

  useEffect(() => { load(); }, [load]);

  const save = useCallback(async (updates: UpdateOf<Person>) => {
    if (!person) return;
    setSaving(true);
    try {
      const updated = await updatePerson(person.id, updates);
      setPerson(updated);
    } catch (e) { console.error(e); } finally { setSaving(false); }
  }, [person]);

  const handleLicenseScan = useCallback(async (data: AamvaData) => {
    const updates: Partial<Person> = {};
    if (data.firstName)     updates.first_name   = data.firstName;
    if (data.middleName)    updates.middle_name  = data.middleName;
    if (data.lastName)      updates.last_name    = data.lastName;
    if (data.address)       updates.address      = data.address;
    if (data.city)          updates.city         = data.city;
    if (data.state)         updates.state        = data.state;
    if (data.zip)           updates.zip          = data.zip;
    if (data.dob)           updates.dob          = data.dob;
    if (data.sex)           updates.sex          = data.sex;
    if (data.licenseNumber) { updates.id_type = "Driver's License"; updates.id_number = data.licenseNumber; }
    if (data.expiration)    updates.id_expiration = data.expiration;
    await save(updates);
    setScanKey((k) => k + 1); // remount uncontrolled inputs to show new values
  }, [save]);

  const handleAddNote = async () => {
    const text = newNote.trim();
    if (!text || !person || noteSaving) return;
    setNoteSaving(true);
    setNoteError("");
    try {
      const saved = await addPersonNote(person.id, text, noteType, notePopup);
      setNotes((prev) => [saved, ...prev]);
      setNewNote("");
      setNotePopup(false);
    } catch (e) {
      setNoteError(`Note NOT saved: ${errorMessage(e)}. Your text is still here; try again.`);
    } finally { setNoteSaving(false); }
  };

  const handleToggleNotePopup = async (noteId: string, currentPopup: boolean) => {
    const newVal = !currentPopup;
    setNoteError("");
    try {
      await togglePersonNotePopup(noteId, newVal);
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

  const handlePhotoIdFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !person) return;
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (file.type === "application/pdf") {
      setUploadingId(true);
      try {
        const url = await uploadPersonPhotoId(person.id, file);
        setPerson((p) => p ? { ...p, photo_id_url: url } : p);
      } catch (err: unknown) {
        alert(`Upload failed: ${(err as { message?: string })?.message || "Unknown error"}`);
      } finally { setUploadingId(false); }
      return;
    }
    setCropOriginalFile(file);
    setCropSide("front");
    setCropImageUrl(URL.createObjectURL(file));
  };

  const handlePhotoIdBackFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !person) return;
    if ((e.target as HTMLInputElement).value) (e.target as HTMLInputElement).value = "";
    if (file.type === "application/pdf") {
      setUploadingIdBack(true);
      try {
        const url = await uploadPersonPhotoIdBack(person.id, file);
        setPerson((p) => p ? { ...p, photo_id_back_url: url } : p);
      } catch (err: unknown) {
        alert(`Upload failed: ${(err as { message?: string })?.message || "Unknown error"}`);
      } finally { setUploadingIdBack(false); }
      return;
    }
    setCropOriginalFile(file);
    setCropSide("back");
    setCropImageUrl(URL.createObjectURL(file));
  };

  const handleCropApply = async (blob: Blob) => {
    if (!person) return;
    setCropImageUrl(null);
    if (cropSide === "back") {
      setUploadingIdBack(true);
      try {
        const url = await uploadPersonPhotoIdFromBlob(person.id, blob, "back");
        setPerson((p) => p ? { ...p, photo_id_back_url: url } : p);
      } catch (err: unknown) {
        alert(`Upload failed: ${(err as { message?: string })?.message || "Unknown error"}`);
      } finally { setUploadingIdBack(false); }
    } else {
      setUploadingId(true);
      try {
        const url = await uploadPersonPhotoIdFromBlob(person.id, blob, "front");
        setPerson((p) => p ? { ...p, photo_id_url: url } : p);
      } catch (err: unknown) {
        alert(`Upload failed: ${(err as { message?: string })?.message || "Unknown error"}`);
      } finally { setUploadingId(false); }
    }
  };

  const handleCropUseOriginal = async () => {
    if (!person || !cropOriginalFile) return;
    setCropImageUrl(null);
    if (cropSide === "back") {
      setUploadingIdBack(true);
      try {
        const url = await uploadPersonPhotoIdBack(person.id, cropOriginalFile);
        setPerson((p) => p ? { ...p, photo_id_back_url: url } : p);
      } catch (err: unknown) {
        alert(`Upload failed: ${(err as { message?: string })?.message || "Unknown error"}`);
      } finally { setUploadingIdBack(false); }
    } else {
      setUploadingId(true);
      try {
        const url = await uploadPersonPhotoId(person.id, cropOriginalFile);
        setPerson((p) => p ? { ...p, photo_id_url: url } : p);
      } catch (err: unknown) {
        alert(`Upload failed: ${(err as { message?: string })?.message || "Unknown error"}`);
      } finally { setUploadingId(false); }
    }
  };

  const handleRecrop = (side: "front" | "back") => {
    const url = side === "back" ? person?.photo_id_back_url : person?.photo_id_url;
    if (!url) return;
    setCropSide(side);
    setCropOriginalFile(null);
    setCropImageUrl(url);
  };

  const handleDeletePhotoId = async (side: "front" | "back" = "front") => {
    const url = side === "back" ? person?.photo_id_back_url : person?.photo_id_url;
    if (!url || !person) return;
    setDeletingId(true);
    try {
      await deletePersonPhotoId(person.id, url, side);
      setPerson((p) => p ? { ...p, [side === "back" ? "photo_id_back_url" : "photo_id_url"]: undefined } : p);
      if (side === "front") setConfirmDeleteId(false);
      else setConfirmDeleteIdBack(false);
    } catch { } finally { setDeletingId(false); }
  };

  const printProfile = () => {
    if (!person) return;
    const w = window.open("", "_blank", "width=820,height=1060");
    if (!w) return;
    const fullName = `${person.first_name}${person.middle_name ? ` ${person.middle_name}` : ""} ${person.last_name}`;
    const fld = (label: string, value: string) =>
      `<div style="margin-bottom:8px;"><div style="font-size:9px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:0.4px;">${label}</div><div style="font-size:12px;color:#0f172a;margin-top:1px;">${value || "—"}</div></div>`;
    const section = (title: string, color: string, content: string) =>
      `<div style="margin-bottom:10px;border:1px solid ${color}40;border-radius:6px;overflow:hidden;"><div style="background:${color}18;padding:6px 12px;font-size:10px;font-weight:700;color:${color};text-transform:uppercase;">${title}</div><div style="padding:10px 12px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px 16px;">${content}</div></div>`;
    w.document.write(`<html><head><title>Contact Profile — ${fullName}</title>
    <style>*{box-sizing:border-box;margin:0;padding:0;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important;color-adjust:exact!important;}body{background:#fff;font-family:Arial,sans-serif;}@media print{@page{size:letter;margin:0}}</style>
    </head><body>
    <div style="width:7.5in;padding:0.25in;">
      <div style="background:#0f2942;color:#fff;padding:10px 16px;border-radius:6px 6px 0 0;display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <div><div style="font-size:15px;font-weight:800;">MORGAN COUNTY ANIMAL SERVICES</div><div style="font-size:10px;color:#93c5fd;margin-top:2px;">ShelterTrace · Contact Profile</div></div>
        <div style="text-align:right;"><div style="font-size:18px;font-weight:800;">${fullName}</div><div style="font-size:11px;color:#93c5fd;">${person.pid} · ${person.role}</div></div>
      </div>
      ${section("#0f766e", "#0f766e", fld("First Name", person.first_name) + fld("Middle Name", person.middle_name || "") + fld("Last Name", person.last_name) + fld("Role", person.role) + fld("Phone", person.phone || "") + fld("Email", person.email || "") + fld("Date of Birth", person.dob ? `${person.dob} (${calcAge(person.dob)})` : "") + fld("Sex", person.sex || "") + fld("Date Added", formatDate(person.date_added || "")))}
      ${section("Address", "#1d4ed8", fld("Street", person.address || "") + fld("City", person.city || "") + fld("State", person.state || "") + fld("ZIP", person.zip || ""))}
      ${section("Identification", "#d97706", fld("ID Type", person.id_type || "") + fld("ID Number", person.id_number || "") + fld("ID State", person.id_state || "") + fld("ID Expiration", person.id_expiration ? formatDate(person.id_expiration) : ""))}
      ${(person.hair_color || person.eye_color || person.height || person.weight) ? section("Physical Description", "#7c3aed", fld("Hair", person.hair_color || "") + fld("Eyes", person.eye_color || "") + fld("Height", person.height || "") + fld("Weight", person.weight || "")) : ""}
      ${adoptions.length > 0 ? `<div style="margin-bottom:10px;"><div style="font-size:10px;font-weight:700;color:#16a34a;text-transform:uppercase;margin-bottom:4px;">Adoptions (${adoptions.length})</div><table style="width:100%;border-collapse:collapse;font-size:11px;"><thead><tr style="background:#dcfce7;"><th style="padding:3px 8px;text-align:left;border:1px solid #bbf7d0;">Animal</th><th style="padding:3px 8px;text-align:left;border:1px solid #bbf7d0;">Date</th></tr></thead><tbody>${adoptions.map((a) => `<tr><td style="padding:3px 8px;border:1px solid #e2e8f0;">${a.animal_name}</td><td style="padding:3px 8px;border:1px solid #e2e8f0;">${a.adoption_date}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${notes.length > 0 ? `<div style="margin-bottom:10px;"><div style="font-size:10px;font-weight:700;color:#475569;text-transform:uppercase;margin-bottom:4px;">Notes (${notes.length})</div>${notes.map((n) => `<div style="padding:5px 8px;border:1px solid #e2e8f0;border-radius:4px;margin-bottom:4px;font-size:11px;"><span style="font-weight:600;color:#475569;">${n.type} · ${n.date} ${n.time}</span><br/>${n.text}</div>`).join("")}</div>` : ""}
      <div style="margin-top:8px;display:flex;justify-content:space-between;font-size:9px;color:#94a3b8;"><span>Printed ${new Date().toLocaleString()}</span><span>ShelterTrace v1.0 · Shelter Data Systems · © ${new Date().getFullYear()}</span></div>
    </div>
    <script>window.onload=()=>window.print()</script>
    </body></html>`);
    w.document.close();
  };

  if (loading) return <AppShell title="Contact"><div style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>Loading…</div></AppShell>;
  if (!person) return null;

  const initials = `${person.first_name?.[0] || ""}${person.last_name?.[0] || ""}`.toUpperCase();
  const fullName = `${person.first_name}${person.middle_name ? ` ${person.middle_name}` : ""} ${person.last_name}`;

  const roleBgColor: Record<string, string> = {
    "Adopter": "#dcfce7", "Previous Owner": "#fef3c7", "Foster Parent": "#dbeafe",
    "Volunteer": "#f3e8ff", "Witness": "#fce7f3", "Complainant": "#fee2e2",
    "Animal Control Officer": "#ccfbf1",
  };
  const roleTextColor: Record<string, string> = {
    "Adopter": "#15803d", "Previous Owner": "#d97706", "Foster Parent": "#1d4ed8",
    "Volunteer": "#7c3aed", "Witness": "#db2777", "Complainant": "#dc2626",
    "Animal Control Officer": "#0f766e",
  };

  const citStatusColor = (s?: string) => {
    if (!s) return { bg: "#f1f5f9", text: "#475569" };
    if (s === "Paid") return { bg: "#dcfce7", text: "#15803d" };
    if (s === "Dismissed") return { bg: "#e0f2fe", text: "#0369a1" };
    if (s === "Pending") return { bg: "#fef3c7", text: "#d97706" };
    return { bg: "#fee2e2", text: "#dc2626" };
  };

  return (
    <AppShell title={`${person.first_name} ${person.last_name}`}>
      {notesLoadError && (
        <div role="alert" style={{ background: "var(--d-danger-bg, #fee2e2)", border: "2px solid var(--d-danger-edge, #dc2626)", borderRadius: 8, padding: "10px 16px", marginBottom: 14, fontSize: 13, fontWeight: 700, color: "var(--d-danger-fg, #7f1d1d)" }}>
          Notes could not be loaded, so safety alerts may be missing. ({notesLoadError})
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
                <div style={{ fontSize: 12, opacity: 0.9 }}>{person.first_name} {person.last_name} ({person.pid})</div>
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

      <div style={{ maxWidth: 1100 }}>
        {/* Back + header actions */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <button className="btn btn-secondary btn-sm" onClick={() => router.push("/people")}>← Back</button>
          <div style={{ flex: 1 }} />
          {saving && <span style={{ fontSize: 12, color: "var(--teal)" }}>Saving…</span>}
          <button className="btn btn-secondary btn-sm" onClick={printProfile}>🖨 Print Profile</button>
        </div>

        {/* Header card */}
        <div className="card" style={{ marginBottom: 20, padding: "16px 20px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            {person.photo_id_url ? (
              <PhotoIdThumb url={person.photo_id_url} name={fullName} size={64} />
            ) : (
              <div style={{
                width: 64, height: 64, borderRadius: "50%", background: "var(--teal-fill)",
                color: "#fff", fontSize: 22, fontWeight: 800,
                display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
              }}>
                {initials}
              </div>
            )}
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <h1 style={{ fontSize: 22, fontWeight: 800, margin: 0 }}>{fullName}</h1>
                <span style={{
                  background: bgColor(roleBgColor[person.role] || "#f1f5f9"),
                  color: fgColor(roleTextColor[person.role] || "#475569"),
                  padding: "2px 10px", borderRadius: 20, fontSize: 11, fontWeight: 700,
                }}>
                  {person.role}
                </span>
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4, display: "flex", gap: 16, flexWrap: "wrap" }}>
                <span>{person.pid}</span>
                {person.dob && <span>DOB: {person.dob} · {calcAge(person.dob)}</span>}
                {person.phone && <span>📞 {person.phone}</span>}
                {person.email && <span>✉ {person.email}</span>}
                <span>Added {formatDate(person.date_added || person.created_at || "")}</span>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <div style={{ display: "flex", gap: 6, fontSize: 11, color: "var(--text-secondary)", alignItems: "center" }}>
                {adoptions.length > 0 && <span style={{ background: "var(--d-success-bg, #dcfce7)", color: "var(--d-success-fg, #15803d)", padding: "2px 8px", borderRadius: 10, fontWeight: 700 }}>{adoptions.length} adoption{adoptions.length !== 1 ? "s" : ""}</span>}
                {citations.length > 0 && <span style={{ background: "var(--d-danger-bg, #fee2e2)", color: "var(--d-danger-fg, #dc2626)", padding: "2px 8px", borderRadius: 10, fontWeight: 700 }}>{citations.length} citation{citations.length !== 1 ? "s" : ""}</span>}
                {calls.length > 0 && <span style={{ background: "var(--d-warning-bg, #fff7ed)", color: "var(--d-orange-fg, #ea580c)", padding: "2px 8px", borderRadius: 10, fontWeight: 700 }}>{calls.length} call{calls.length !== 1 ? "s" : ""}</span>}
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", gap: 20, alignItems: "start" }}>
          {/* Left column — avatar + quick stats */}
          <div>
            {person.photo_id_url ? (
              <div style={{ marginBottom: 12, borderRadius: 10, overflow: "hidden", border: "2px solid var(--border)" }}>
                <PhotoIdThumb url={person.photo_id_url} name={fullName} size={160} />
              </div>
            ) : (
              <div style={{
                width: "100%", aspectRatio: "1/1", borderRadius: 10, background: "linear-gradient(135deg, var(--teal), #0d9488)",
                display: "flex", alignItems: "center", justifyContent: "center",
                color: "#fff", fontSize: 52, fontWeight: 800, marginBottom: 12,
              }}>
                {initials}
              </div>
            )}

            {[
              ["PID", person.pid],
              ["Role", person.role],
              ["Phone", person.phone || "—"],
              ["Email", person.email ? person.email.substring(0, 20) + (person.email.length > 20 ? "…" : "") : "—"],
              ["City", person.city || "—"],
              ["Notes", String(notes.length)],
              ["Forms", String(personForms.length)],
            ].map(([l, v]) => (
              <div key={l} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", borderBottom: "1px solid var(--border-light)", fontSize: 12 }}>
                <span style={{ color: "var(--text-secondary)" }}>{l}</span>
                <span style={{ fontWeight: 600, maxWidth: 100, textAlign: "right", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v}</span>
              </div>
            ))}

            <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
              <select
                className="form-select"
                value={person.role}
                onChange={(e) => save({ role: e.target.value })}
                style={{ fontSize: 12 }}
              >
                {PERSON_ROLES.map((r) => <option key={r}>{r}</option>)}
              </select>
              <button className="btn btn-secondary btn-sm" onClick={printProfile}>🖨 Print Profile</button>
            </div>
          </div>

          {/* Right column — collapsible sections */}
          <div>

            {/* ── Personal Information ─────────────────────────────────── */}
            <CollapsibleSection title="Personal Information" color="#0f766e" key={`pi-${scanKey}`}>
              <div style={{ marginBottom: 10 }}>
                <ScanLicenseButton onScan={handleLicenseScan} label="Scan Driver's License" />
                <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 10 }}>Auto-fills name, address, DOB, sex, and license number</span>
              </div>
              <div className="grid-3">
                <F label="First Name *">
                  <input className="form-input" defaultValue={person.first_name} onBlur={(e) => { if (e.target.value !== person.first_name) save({ first_name: e.target.value }); }} />
                </F>
                <F label="Middle Name">
                  <input className="form-input" defaultValue={person.middle_name || ""} onBlur={(e) => save({ middle_name: e.target.value || undefined })} />
                </F>
                <F label="Last Name *">
                  <input className="form-input" defaultValue={person.last_name} onBlur={(e) => { if (e.target.value !== person.last_name) save({ last_name: e.target.value }); }} />
                </F>
                <F label="Role">
                  <select className="form-select" value={person.role} onChange={(e) => save({ role: e.target.value })}>
                    {PERSON_ROLES.map((r) => <option key={r}>{r}</option>)}
                  </select>
                </F>
                <F label="Phone">
                  <input className="form-input" defaultValue={person.phone || ""} onBlur={(e) => save({ phone: e.target.value || undefined })} />
                </F>
                <F label="Email">
                  <input className="form-input" type="email" defaultValue={person.email || ""} onBlur={(e) => save({ email: e.target.value || undefined })} />
                </F>
                <F label="Date of Birth">
                  <DateInput className="form-input" value={person.dob || ""} onChange={(e) => save({ dob: e.target.value || null })} />
                  {person.dob && <div style={{ fontSize: 10, color: "var(--teal)", marginTop: 3, fontWeight: 700 }}>Age: {calcAge(person.dob)}</div>}
                </F>
                <F label="Sex">
                  <select className="form-select" value={person.sex || ""} onChange={(e) => save({ sex: e.target.value || undefined })}>
                    {SEXES.map((s) => <option key={s} value={s}>{s || "— Select —"}</option>)}
                  </select>
                </F>
              </div>
            </CollapsibleSection>

            {/* ── Address ──────────────────────────────────────────────── */}
            <CollapsibleSection title="Address" color="#1d4ed8" key={`addr-${scanKey}`}>
              <div className="grid-3">
                <F label="Street Address">
                  <input className="form-input" defaultValue={person.address || ""} onBlur={(e) => save({ address: e.target.value || undefined })} style={{ gridColumn: "1 / -1" }} />
                </F>
                <F label="City">
                  <input className="form-input" defaultValue={person.city || ""} onBlur={(e) => save({ city: e.target.value || undefined })} />
                </F>
                <F label="State">
                  <input className="form-input" defaultValue={person.state || ""} onBlur={(e) => save({ state: e.target.value || undefined })} placeholder="GA" style={{ maxWidth: 80 }} />
                </F>
                <F label="ZIP">
                  <input className="form-input" defaultValue={person.zip || ""} onBlur={(e) => save({ zip: e.target.value || undefined })} placeholder="30655" style={{ maxWidth: 100 }} />
                </F>
              </div>
              {(person.address || person.city) && (
                <div style={{ marginTop: 8 }}>
                  <a
                    href={`https://maps.google.com/?q=${encodeURIComponent([person.address, person.city, person.state, person.zip].filter(Boolean).join(", "))}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: 11 }}
                  >
                    🗺 Open in Maps
                  </a>
                </div>
              )}
            </CollapsibleSection>

            {/* ── Identification ───────────────────────────────────────── */}
            <CollapsibleSection title="Identification" color="#d97706" key={`id-${scanKey}`}>
              <div className="grid-3">
                <F label="ID Type">
                  <select className="form-select" value={person.id_type || ""} onChange={(e) => save({ id_type: e.target.value || undefined })}>
                    {ID_TYPES.map((t) => <option key={t} value={t}>{t || "— Select —"}</option>)}
                  </select>
                </F>
                <F label="ID Number">
                  <input className="form-input" defaultValue={person.id_number || ""} onBlur={(e) => save({ id_number: e.target.value || undefined })} />
                </F>
                <F label="ID State">
                  <input className="form-input" defaultValue={person.id_state || ""} onBlur={(e) => save({ id_state: e.target.value || undefined })} placeholder="GA" style={{ maxWidth: 80 }} />
                </F>
                <F label="ID Expiration">
                  <DateInput className="form-input" value={person.id_expiration || ""} onChange={(e) => save({ id_expiration: e.target.value || undefined })} />
                </F>
              </div>

              {/* Photo ID — Front & Back */}
              <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--border-light)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                  <span style={{ fontWeight: 700, fontSize: 12, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: 0.5 }}>Photo ID</span>
                  {person.photo_id_url && <span className="pill" style={{ fontSize: 11, background: "var(--d-success-bg, #dcfce7)", color: "var(--d-success-fg, #15803d)", fontWeight: 700, padding: "2px 8px", borderRadius: 10 }}>✓ Front</span>}
                  {person.photo_id_back_url && <span className="pill" style={{ fontSize: 11, background: "var(--d-success-bg, #dcfce7)", color: "var(--d-success-fg, #15803d)", fontWeight: 700, padding: "2px 8px", borderRadius: 10 }}>✓ Back</span>}
                </div>
                <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                  {/* Front */}
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase" }}>Front</div>
                    {person.photo_id_url ? (
                      <div>
                        <PhotoIdThumb url={person.photo_id_url} name={fullName} size={90} />
                        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                          <button className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} onClick={() => handleRecrop("front")}>✂️ Recrop</button>
                          <button className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} onClick={() => fileInputRef.current?.click()} disabled={uploadingId}>
                            {uploadingId ? "…" : "🔄"}
                          </button>
                          {!confirmDeleteId ? (
                            <button className="btn btn-ghost btn-sm" style={{ fontSize: 11, color: "var(--d-danger-fg, #dc2626)" }} onClick={() => setConfirmDeleteId(true)}>🗑</button>
                          ) : (
                            <>
                              <button className="btn btn-sm" style={{ background: "var(--d-danger-fill, #dc2626)", color: "#fff", fontSize: 11 }} onClick={() => handleDeletePhotoId("front")} disabled={deletingId}>Delete?</button>
                              <button className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} onClick={() => setConfirmDeleteId(false)}>Cancel</button>
                            </>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div style={{ width: 72, height: 72, border: "2px dashed var(--border)", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 22, marginBottom: 6 }}>🪪</div>
                        <button className="btn btn-primary btn-sm" style={{ fontSize: 11 }} onClick={() => fileInputRef.current?.click()} disabled={uploadingId}>
                          {uploadingId ? "Uploading…" : "📎 Upload Front"}
                        </button>
                      </div>
                    )}
                  </div>
                  {/* Back */}
                  <div style={{ flex: 1, minWidth: 180 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-muted)", marginBottom: 6, textTransform: "uppercase" }}>Back</div>
                    {person.photo_id_back_url ? (
                      <div>
                        <PhotoIdThumb url={person.photo_id_back_url} name={`${fullName} (back)`} size={90} />
                        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                          <button className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} onClick={() => handleRecrop("back")}>✂️ Recrop</button>
                          {!confirmDeleteIdBack ? (
                            <button className="btn btn-ghost btn-sm" style={{ fontSize: 11, color: "var(--d-danger-fg, #dc2626)" }} onClick={() => setConfirmDeleteIdBack(true)}>🗑</button>
                          ) : (
                            <>
                              <button className="btn btn-sm" style={{ background: "var(--d-danger-fill, #dc2626)", color: "#fff", fontSize: 11 }} onClick={() => handleDeletePhotoId("back")} disabled={deletingId}>Delete?</button>
                              <button className="btn btn-ghost btn-sm" style={{ fontSize: 11 }} onClick={() => setConfirmDeleteIdBack(false)}>Cancel</button>
                            </>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <div style={{ width: 72, height: 72, border: "2px dashed var(--border)", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 22, marginBottom: 6 }}>🪪</div>
                        <label className="btn btn-secondary btn-sm" style={{ fontSize: 11, cursor: "pointer" }}>
                          {uploadingIdBack ? "Uploading…" : "📎 Upload Back"}
                          <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" style={{ display: "none" }} onChange={handlePhotoIdBackFile} disabled={uploadingIdBack} />
                        </label>
                      </div>
                    )}
                  </div>
                </div>
                <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" style={{ display: "none" }} onChange={handlePhotoIdFile} />
              </div>

              {/* Crop modal */}
              {cropImageUrl && (
                <CropIdPhotoModal
                  imageUrl={cropImageUrl}
                  title={`Crop Photo ID — ${cropSide === "back" ? "Back" : "Front"}`}
                  onApply={handleCropApply}
                  onUseOriginal={handleCropUseOriginal}
                  onClose={() => setCropImageUrl(null)}
                />
              )}
            </CollapsibleSection>

            {/* ── Physical Description ─────────────────────────────────── */}
            <CollapsibleSection title="Physical Description" color="#7c3aed">
              <div className="grid-3" style={{ marginBottom: 4 }}>
                <F label="Hair Color">
                  <select className="form-select" value={person.hair_color || ""} onChange={(e) => save({ hair_color: e.target.value || undefined })}>
                    {HAIR_COLORS.map((c) => <option key={c} value={c}>{c || "— Select —"}</option>)}
                  </select>
                </F>
                <F label="Eye Color">
                  <select className="form-select" value={person.eye_color || ""} onChange={(e) => save({ eye_color: e.target.value || undefined })}>
                    {PERSON_EYE_COLORS.map((c) => <option key={c} value={c}>{c || "— Select —"}</option>)}
                  </select>
                </F>
                <F label="Height">
                  <input className="form-input" defaultValue={person.height || ""} onBlur={(e) => save({ height: e.target.value || undefined })} placeholder='e.g. 5&apos;10"' />
                </F>
                <F label="Weight">
                  <input className="form-input" defaultValue={person.weight || ""} onBlur={(e) => save({ weight: e.target.value || undefined })} placeholder="e.g. 165 lbs" />
                </F>
              </div>
              <div style={{ fontSize: 11, color: "var(--text-muted)", fontStyle: "italic" }}>Physical description is used for suspect/violator identification.</div>
            </CollapsibleSection>

            {/* ── Dispatch Calls ───────────────────────────────────────── */}
            <CollapsibleSection title={`Dispatch Calls (${calls.length})`} color="#ea580c" defaultOpen={false}>
              {calls.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No dispatch calls linked to this person.</div>
              ) : (
                <table className="data-table">
                  <thead><tr><th>Call #</th><th>Date</th><th>Type</th><th>Address</th><th>Role</th></tr></thead>
                  <tbody>
                    {calls.map((pc) => {
                      const c = pc.call;
                      if (!c) return null;
                      return (
                        <tr key={pc.id} style={{ cursor: "pointer" }} onClick={() => router.push(`/dispatch/${c.id}`)}>
                          <td style={{ fontFamily: "monospace", fontSize: 12 }}>{c.id}</td>
                          <td style={{ fontSize: 12 }}>{c.date_reported ? formatDate(c.date_reported) : "—"}</td>
                          <td><span className="badge" style={{ background: "var(--d-warning-bg, #fff7ed)", color: "var(--d-orange-fg, #ea580c)" }}>{c.type}</span></td>
                          <td style={{ fontSize: 12 }}>{[c.address, c.city].filter(Boolean).join(", ") || "—"}</td>
                          <td style={{ fontSize: 12 }}>{pc.role}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CollapsibleSection>

            {/* ── Citations ────────────────────────────────────────────── */}
            <CollapsibleSection title={`Citations (${citations.length})`} color="#dc2626" defaultOpen={false}>
              {citations.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No citations on file for this person.</div>
              ) : (
                <table className="data-table">
                  <thead><tr><th>Citation #</th><th>Date</th><th>Violations</th><th>Status</th></tr></thead>
                  <tbody>
                    {citations.map((c) => {
                      const sc = citStatusColor(c.status);
                      return (
                        <tr key={c.id} style={{ cursor: "pointer" }} onClick={() => router.push(`/citations?id=${c.id}`)}>
                          <td style={{ fontFamily: "monospace", fontSize: 12, fontWeight: 600 }}>{c.citation_number}</td>
                          <td style={{ fontSize: 12 }}>{c.date ? formatDate(c.date) : "—"}</td>
                          <td style={{ fontSize: 12 }}>{c.violations?.length ? `${c.violations.length} violation${c.violations.length !== 1 ? "s" : ""}` : c.violation_desc || "—"}</td>
                          <td><span className="badge" style={{ background: bgColor(sc.bg), color: fgColor(sc.text) }}>{c.status || "Pending"}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CollapsibleSection>

            {/* ── Animals ──────────────────────────────────────────────── */}
            <CollapsibleSection title={`Animals (${linkedAnimals.length})`} color="#1a8a8a" defaultOpen={linkedAnimals.length > 0}>
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
                <button className="btn btn-primary btn-sm" onClick={() => setShowLinkAnimal(true)}>+ Link Animal</button>
              </div>
              {linkedAnimals.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No animals linked to this person yet.</div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10 }}>
                  {linkedAnimals.map((la) => (
                    <div key={la.animal_id} className="card" style={{ padding: 12 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        {la.animal?.photo_url ? (
                          <img src={la.animal.photo_url} alt="" style={{ width: 44, height: 44, borderRadius: 8, objectFit: "cover" }} />
                        ) : (
                          <div style={{ width: 44, height: 44, borderRadius: 8, background: "var(--d-surface-alt, #f1f5f9)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>
                            {la.animal?.species === "Dog" ? "🐕" : la.animal?.species === "Cat" ? "🐈" : "🐾"}
                          </div>
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <a href={`/animals/${la.animal_id}`} style={{ fontWeight: 700, fontSize: 13, color: "var(--teal)", textDecoration: "none" }}>{la.animal?.name || "—"}</a>
                          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{la.animal?.species} · {la.animal?.breed || "—"} · {displayAge(la.animal?.age)}</div>
                        </div>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8 }}>
                        <span className="badge" style={{ background: "var(--d-teal-bg, #f0fdfa)", color: "var(--teal)", fontSize: 10 }}>{la.role}</span>
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: 10, color: "var(--d-danger-fg, #dc2626)" }}
                          onClick={async () => { await unlinkAnimalFromPerson(la.animal_id, id); setLinkedAnimals((prev) => prev.filter((x) => x.animal_id !== la.animal_id)); }}
                        >
                          Unlink
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CollapsibleSection>

            {/* ── Adoptions ────────────────────────────────────────────── */}
            <CollapsibleSection title={`Adoptions (${adoptions.length})`} color="#0d9488" defaultOpen={adoptions.length > 0}>
              {adoptions.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No adoption records for this person.</div>
              ) : (
                <table className="data-table">
                  <thead><tr><th>Animal</th><th>Animal ID</th><th>Adoption Date</th><th>Notes</th><th>Receipt</th></tr></thead>
                  <tbody>
                    {adoptions.map((a) => {
                      const linked = adoptionReceipts.find(
                        (r) => r.animal_id === a.animal_id &&
                          r.departure_date && a.adoption_date &&
                          new Date(r.departure_date).toDateString() === new Date(a.adoption_date).toDateString()
                      );
                      return (
                        <tr key={a.id}>
                          <td style={{ fontWeight: 600, cursor: "pointer" }} onClick={() => router.push(`/animals/${a.animal_id}`)}>{a.animal_name}</td>
                          <td style={{ fontFamily: "monospace", fontSize: 12, cursor: "pointer" }} onClick={() => router.push(`/animals/${a.animal_id}`)}>{a.animal_id}</td>
                          <td style={{ fontSize: 12 }}>{a.adoption_date ? formatDate(a.adoption_date) : "—"}</td>
                          <td style={{ fontSize: 12, color: "var(--text-secondary)" }}>{a.notes || "—"}</td>
                          <td onClick={(e) => e.stopPropagation()}>
                            {linked ? (
                              <ReprintReceiptButton receipt={linked} className="btn btn-primary btn-sm" style={{ fontSize: 12, padding: "4px 10px" }} />
                            ) : (
                              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>No receipt</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CollapsibleSection>

            {/* ── Forms ────────────────────────────────────────────────── */}
            <CollapsibleSection title={`Forms (${personForms.length})`} color="#4f46e5" defaultOpen={false}>
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
                <GenerateFormButton
                  size="sm"
                  label="Generate Form"
                  prefill={{
                    person_id: person.id,
                    person_first: person.first_name,
                    person_last: person.last_name,
                    person_address: person.address,
                    person_city: person.city,
                    person_state: person.state,
                    person_zip: person.zip,
                    person_phone: person.phone,
                    person_email: person.email,
                  } as FormPreFill}
                  onSaved={(form) => setPersonForms((prev) => [form, ...prev])}
                />
              </div>
              {personForms.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No forms linked to this person yet.</div>
              ) : (
                <table className="data-table">
                  <thead><tr><th>Type</th><th>Summary</th><th>Officer</th><th>Date</th><th></th></tr></thead>
                  <tbody>
                    {personForms.map((f) => (
                      <tr key={f.id} style={{ cursor: "pointer" }} onClick={() => router.push(`/forms?id=${f.id}`)}>
                        <td><span className="badge" style={{ background: "var(--d-info-bg, #eff6ff)", color: "var(--d-purple-fg, #4f46e5)" }}>{f.form_type.replace(/_/g, " ")}</span></td>
                        <td style={{ fontSize: 12, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {(f.form_data as Record<string, unknown>).foster_name as string ||
                            (f.form_data as Record<string, unknown>).to as string ||
                            [(f.form_data as Record<string, unknown>).name_first, (f.form_data as Record<string, unknown>).name_last].filter(Boolean).join(" ") ||
                            [(f.form_data as Record<string, unknown>).adopter_first, (f.form_data as Record<string, unknown>).adopter_last].filter(Boolean).join(" ") || "—"}
                        </td>
                        <td style={{ fontSize: 12 }}>{f.officer || f.created_by || "—"}</td>
                        <td style={{ fontSize: 12 }}>{f.created_at ? formatDate(f.created_at) : "—"}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <ReprintFormButton form={f} personEmail={person.email} onNavigate={() => router.push(`/forms?id=${f.id}`)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CollapsibleSection>

            {/* ── Notes ────────────────────────────────────────────────── */}
            <CollapsibleSection title={`Notes (${notes.length})`} color="#475569">
              <div style={{ marginBottom: 14 }}>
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
                    {NOTE_TYPES.map((t) => <option key={t}>{t}</option>)}
                  </select>
                  <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer", fontSize: 12, color: notePopup ? "var(--d-orange-fg, #b45309)" : "var(--text-secondary)", fontWeight: notePopup ? 700 : 400, background: notePopup ? "var(--d-warning-bg, #fef3c7)" : "transparent", border: notePopup ? "1px solid var(--d-warning-edge, #fde68a)" : "1px solid transparent", borderRadius: 6, padding: "3px 10px" }}>
                    <input type="checkbox" checked={notePopup} onChange={(e) => setNotePopup(e.target.checked)} />
                    ⚠️ Popup alert
                  </label>
                  <button className="btn btn-primary btn-sm" onClick={handleAddNote} disabled={noteSaving || !newNote.trim()}>{noteSaving ? "Saving…" : "Add Note"}</button>
                </div>
                {noteError && <div role="alert" style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: "var(--d-danger-fg, #dc2626)" }}>{noteError}</div>}
              </div>
              {notes.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No notes yet.</div>
              ) : sortedNotes.map((n) => (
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
                  <div style={{ fontSize: 13 }}>{n.text}</div>
                </div>
              ))}
            </CollapsibleSection>

            {/* ── Receipts ─────────────────────────────────────────────── */}
            <CollapsibleSection title={`Receipts (${receipts.length})`} color="#059669" defaultOpen={false}>
              {receipts.length === 0 ? (
                <div style={{ color: "var(--text-muted)", textAlign: "center", padding: "12px 0" }}>No receipts linked to this person.</div>
              ) : (
                <table className="data-table">
                  <thead><tr><th>Receipt #</th><th>Date</th><th>Category</th><th>Payment</th><th>Total</th></tr></thead>
                  <tbody>
                    {receipts.map((r) => (
                      <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => router.push(`/receipts?id=${r.id}`)}>

                        <td style={{ fontFamily: "monospace", fontSize: 12 }}>{r.id}</td>
                        <td style={{ fontSize: 12 }}>{r.date ? formatDate(r.date) : "—"}</td>
                        <td><span className="badge" style={{ background: "var(--d-success-bg, #d1fae5)", color: "var(--d-success-fg, #059669)" }}>{r.category}</span></td>
                        <td style={{ fontSize: 12 }}>{r.payment_method}</td>
                        <td style={{ fontWeight: 700, color: "var(--d-success-fg, #059669)" }}>${r.total?.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CollapsibleSection>

            {/* ── Pet Licenses ─────────────────────────────────────────── */}
            <CollapsibleSection title={`Pet Licenses (${personLicenses.length})`} color="#0f2942" defaultOpen={false}>
              {personLicenses.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "8px 0" }}>
                  No pet licenses linked to this person.{" "}
                  <a href="/pet-licenses" style={{ color: "var(--teal)", fontWeight: 700 }}>Go to License Registry →</a>
                </div>
              ) : (
                <table className="data-table">
                  <thead><tr><th>License #</th><th>Pet Name</th><th>Species</th><th>Issue Date</th><th>Expires</th><th>Status</th></tr></thead>
                  <tbody>
                    {personLicenses.map((lic) => {
                      const expired = lic.expiration_date && new Date(`${lic.expiration_date}T00:00:00`) < new Date();
                      return (
                        <tr key={lic.id}>
                          <td style={{ fontFamily: "monospace", fontWeight: 700, fontSize: 12 }}>{lic.license_number}</td>
                          <td style={{ fontSize: 12 }}>{lic.pet_name || "—"}</td>
                          <td style={{ fontSize: 12 }}>{lic.species || "—"}</td>
                          <td style={{ fontSize: 12 }}>{lic.issue_date || "—"}</td>
                          <td style={{ fontSize: 12, color: expired ? "var(--d-danger-fg, #dc2626)" : "inherit", fontWeight: expired ? 700 : 400 }}>{lic.expiration_date || "—"}</td>
                          <td><span className="pill" style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: expired ? "var(--d-danger-bg, #fee2e2)" : "var(--d-success-bg, #dcfce7)", color: expired ? "var(--d-danger-fg, #b91c1c)" : "var(--d-success-fg, #15803d)" }}>{expired ? "Expired" : (lic.status ?? "Active")}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CollapsibleSection>

          </div>
        </div>
      </div>

      {/* Link Animal Modal */}
      {showLinkAnimal && person && (
        <LinkAnimalModal
          personId={person.id}
          personName={`${person.first_name} ${person.last_name}`}
          onLinked={({ animal, role }) => {
            setLinkedAnimals((prev) => [...prev, { animal_id: animal.id, person_id: person.id, role, animal }]);
            setShowLinkAnimal(false);
          }}
          onClose={() => setShowLinkAnimal(false)}
        />
      )}
    </AppShell>
  );
}
