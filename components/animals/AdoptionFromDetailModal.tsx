"use client";
import { useState, useMemo } from "react";
import type { Animal, Person, DepartureReceipt } from "@/lib/types";
import { createAdoption, updateAnimal, logKennelMoveOrKeep, createDepartureReceipt, linkAnimalToPerson } from "@/lib/data";
import { buildDepartureReceiptPayload, writeReceiptToWindow } from "@/lib/departureReceipt";
import { getCurrentUser, getCurrentUserName } from "@/lib/auth";
import { today, genReceiptId } from "@/lib/utils";
import DateInput from "@/components/ui/DateInput";
import { isDeparturePersonComplete } from "@/lib/personValidation";
import { fixedLabel, fixedState } from "@/lib/animalStatus";
import PersonRequiredSelector from "@/components/people/PersonRequiredSelector";

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="form-group"><label className="form-label">{label}</label>{children}</div>;
}

export interface AdoptionFeeItem {
  item: string;
  amount: number;
}

export interface AdoptionReceiptInfo {
  adopterName: string;
  adopterPerson: Person | null;
  fees: AdoptionFeeItem[];
  totalFees: number;
  paymentMethod: string;
  conditions?: string;
  spayNeuterAgreement: boolean;
}

interface Props {
  animal: Animal;
  people: Person[];
  onSuccess: (updated: Animal, info: AdoptionReceiptInfo, receipt: DepartureReceipt) => void;
  onClose: () => void;
}

const PAYMENT_METHODS = ["Cash", "Credit Card", "Debit Card", "Check", "Money Order", "Online"];

const DEFAULT_FEES = {
  adoptionFee: 75,
  microchipFee: 20,
  rabiesFee: 15,
  licenseFee: 10,
  spayNeuterDeposit: 50,
};

export default function AdoptionFromDetailModal({ animal, people, onSuccess, onClose }: Props) {
  const [step, setStep] = useState<1 | 2>(1);
  const [selectedAdopter, setSelectedAdopter] = useState<Person | null>(null);
  const [adoptionDate, setAdoptionDate] = useState(today());
  const [adoptionNotes, setAdoptionNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Fees
  const [includeAdoptionFee, setIncludeAdoptionFee]       = useState(true);
  const [adoptionFeeAmt, setAdoptionFeeAmt]               = useState(DEFAULT_FEES.adoptionFee);
  const [includeMicrochip, setIncludeMicrochip]           = useState(!animal.microchip);
  const [microchipAmt, setMicrochipAmt]                   = useState(DEFAULT_FEES.microchipFee);
  const [includeRabies, setIncludeRabies]                 = useState(false);
  const [rabiesAmt, setRabiesAmt]                         = useState(DEFAULT_FEES.rabiesFee);
  const [includeLicense, setIncludeLicense]               = useState(false);
  const [licenseAmt, setLicenseAmt]                       = useState(DEFAULT_FEES.licenseFee);
  // Spay/neuter: a recorded true/false decides the deposit and agreement. An
  // UNKNOWN (NULL) does not default either way: staff must say which applies.
  const recordedFixed = fixedState(animal.fixed);
  const [snChoice, setSnChoice] = useState<"altered" | "not_altered" | null>(recordedFixed === "unknown" ? null : recordedFixed);
  const treatAsFixed = snChoice === "altered";
  const [includeSnDeposit, setIncludeSnDeposit]           = useState(recordedFixed === "not_altered");
  const [snDepositAmt, setSnDepositAmt]                   = useState(DEFAULT_FEES.spayNeuterDeposit);
  const [otherFeeLabel, setOtherFeeLabel]                 = useState("");
  const [otherFeeAmt, setOtherFeeAmt]                     = useState(0);
  const [paymentMethod, setPaymentMethod]                 = useState("Cash");
  const [spayNeuterAgreement, setSpayNeuterAgreement]     = useState(recordedFixed === "not_altered");
  const chooseSn = (c: "altered" | "not_altered") => {
    setSnChoice(c);
    setIncludeSnDeposit(c === "not_altered");
    setSpayNeuterAgreement(c === "not_altered");
  };
  const [conditions, setConditions]                       = useState("");

  const feeItems = useMemo<AdoptionFeeItem[]>(() => {
    const items: AdoptionFeeItem[] = [];
    if (includeAdoptionFee)  items.push({ item: "Adoption Fee", amount: adoptionFeeAmt });
    if (includeMicrochip)    items.push({ item: "Microchip Fee", amount: microchipAmt });
    if (includeRabies)       items.push({ item: "Rabies Vaccination", amount: rabiesAmt });
    if (includeLicense)      items.push({ item: "License Fee", amount: licenseAmt });
    if (includeSnDeposit)    items.push({ item: "Spay/Neuter Deposit", amount: snDepositAmt });
    if (otherFeeLabel.trim() && otherFeeAmt > 0) items.push({ item: otherFeeLabel.trim(), amount: otherFeeAmt });
    return items;
  }, [includeAdoptionFee, adoptionFeeAmt, includeMicrochip, microchipAmt, includeRabies, rabiesAmt,
      includeLicense, licenseAmt, includeSnDeposit, snDepositAmt, otherFeeLabel, otherFeeAmt]);

  const totalFees = useMemo(() => feeItems.reduce((s, f) => s + f.amount, 0), [feeItems]);

  const handleProcess = async () => {
    if (!selectedAdopter || !isDeparturePersonComplete(selectedAdopter) || snChoice === null) return;
    setSaving(true);

    // Open print window NOW — must be synchronous inside the click handler
    // so popup blockers allow it. We write content after async work finishes.
    const printWin = window.open("", "_blank", "width=760,height=1060");

    try {
      const adopterName = `${selectedAdopter.first_name} ${selectedAdopter.last_name}`.trim();
      const receiptId = genReceiptId();

      console.log("[adoption] saving adoption record...");
      await createAdoption({
        animal_id: animal.id,
        animal_name: animal.name,
        adopter_id: selectedAdopter.id,
        adopter_name: adopterName,
        adoption_date: adoptionDate,
        notes: [adoptionNotes, conditions].filter(Boolean).join(" | ") || undefined,
        receipt_id: receiptId,
      });

      await linkAnimalToPerson(animal.id, selectedAdopter.id, "Adopter");

      const updated = await updateAnimal(animal.id, { status: "Adopted", kennel: null });
      await logKennelMoveOrKeep(animal, null, "Adoption");

      console.log("[adoption] adoption saved, generating receipt...");
      const cu = getCurrentUser();
      const officerName = getCurrentUserName();

      const payload = buildDepartureReceiptPayload(updated, {
        departureType: "Adoption",
        person: selectedAdopter,
        personName: adopterName,
        fees: feeItems,
        totalFees,
        paymentMethod,
        conditions,
        officerName,
        officerId: cu?.id,
      });

      const receipt = await createDepartureReceipt(payload);
      console.log("[adoption] receipt saved to database:", receipt);

      console.log("[adoption] opening print window...");
      if (printWin) {
        writeReceiptToWindow(printWin, receipt);
      } else {
        // Popup was blocked — fallback handled by parent via setPendingReceipt
        console.warn("[adoption] print window was blocked by browser");
      }

      const info: AdoptionReceiptInfo = {
        adopterName,
        adopterPerson: selectedAdopter,
        fees: feeItems,
        totalFees,
        paymentMethod,
        conditions,
        spayNeuterAgreement,
      };
      onSuccess(updated, info, receipt);
    } catch (e: unknown) {
      printWin?.close();
      const err = e as { message?: string };
      alert(`Adoption failed: ${err?.message || "Unknown error"}`);
      setSaving(false);
    }
  };

  const feeRow = (
    label: string,
    included: boolean,
    setIncluded: (v: boolean) => void,
    amt: number,
    setAmt: (v: number) => void,
    disabled?: boolean,
  ) => (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 0", borderBottom: "1px solid var(--border-light)" }}>
      <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: disabled ? "default" : "pointer", flex: 1, opacity: disabled ? "var(--d-fade, 0.45)" : 1 }}>
        <input type="checkbox" checked={included} onChange={(e) => !disabled && setIncluded(e.target.checked)} disabled={disabled} />
        <span style={{ fontSize: 13 }}>{label}</span>
      </label>
      <input
        type="number"
        className="form-input"
        value={amt}
        onChange={(e) => setAmt(parseFloat(e.target.value) || 0)}
        style={{ width: 80, textAlign: "right", fontSize: 13, opacity: included ? 1 : "var(--d-fade, 0.4)" }}
        disabled={!included || disabled}
      />
    </div>
  );

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-lg" onClick={(e) => e.stopPropagation()} style={{ maxHeight: "92vh", display: "flex", flexDirection: "column" }}>
        <div className="modal-header">
          <span className="modal-title">🏡 Process Adoption — {animal.name}</span>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        {/* Step tabs */}
        <div style={{ display: "flex", borderBottom: "2px solid var(--border)", padding: "0 20px" }}>
          {[{ n: 1, label: "Adopter" }, { n: 2, label: "Fees & Receipt" }].map(({ n, label }) => (
            <div key={n}
              onClick={() => n === 2 && selectedAdopter ? setStep(2) : n === 1 ? setStep(1) : undefined}
              style={{ padding: "10px 20px", fontSize: 13, fontWeight: step === n ? 700 : 400, color: step === n ? "var(--teal)" : "var(--text-secondary)", borderBottom: step === n ? "2px solid var(--teal)" : "2px solid transparent", marginBottom: -2, cursor: "pointer" }}>
              {n}. {label}
            </div>
          ))}
        </div>

        <div className="modal-body" style={{ overflowY: "auto", flex: 1 }}>

          {/* Step 1: Adopter */}
          {step === 1 && (
            <>
              {/* Animal summary */}
              <div style={{ background: "var(--d-teal-bg, #f0fdfa)", border: "1px solid var(--d-teal-edge, #99f6e4)", borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 13, display: "flex", gap: 16, flexWrap: "wrap" }}>
                <div><b>Animal:</b> {animal.name}</div>
                <div><b>ID:</b> <span style={{ fontFamily: "monospace" }}>{animal.id}</span></div>
                <div><b>Species:</b> {animal.species}</div>
                <div><b>Breed:</b> {animal.breed}</div>
                <div><b>Microchip:</b> {animal.microchip || "None"}</div>
                <div><b>Fixed:</b> {fixedLabel(animal.fixed, { altered: "✓ Yes", not_altered: "✗ No", unknown: "? Unknown — not recorded" })}</div>
              </div>

              <PersonRequiredSelector people={people} selected={selectedAdopter} onChange={setSelectedAdopter} roleForNew="Adopter" label="Adopter" />

              <div className="grid-2" style={{ marginTop: 16 }}>
                <F label="Adoption Date *"><DateInput className="form-input" value={adoptionDate} onChange={(e) => setAdoptionDate(e.target.value)} /></F>
              </div>
            </>
          )}

          {/* Step 2: Fees */}
          {step === 2 && (
            <>
              {selectedAdopter && (
                <div style={{ background: "var(--d-success-bg, #f0fdf4)", border: "1px solid var(--d-success-edge, #86efac)", borderRadius: 6, padding: "8px 12px", fontSize: 13, marginBottom: 14 }}>
                  ✓ Adopter: <b>{selectedAdopter.first_name} {selectedAdopter.last_name}</b>
                  {selectedAdopter.phone && <span> · {selectedAdopter.phone}</span>}
                </div>
              )}

              <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Fees</span>
                <span style={{ fontSize: 11, color: "var(--text-secondary)", fontWeight: 400 }}>Check box to include · edit amount as needed</span>
              </div>

              <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 14px", marginBottom: 12 }}>
                {feeRow("Adoption Fee", includeAdoptionFee, setIncludeAdoptionFee, adoptionFeeAmt, setAdoptionFeeAmt)}
                {feeRow("Microchip Fee", includeMicrochip, setIncludeMicrochip, microchipAmt, setMicrochipAmt, !!animal.microchip && false)}
                {feeRow("Rabies Vaccination", includeRabies, setIncludeRabies, rabiesAmt, setRabiesAmt)}
                {feeRow("License Fee", includeLicense, setIncludeLicense, licenseAmt, setLicenseAmt)}
                {recordedFixed === "unknown" && (
                  <fieldset style={{ border: "2px dashed var(--d-warning-edge, #f59e0b)", background: "var(--d-warning-bg, #fffbeb)", color: "var(--d-warning-fg, #854d0e)", borderRadius: 6, padding: "8px 12px", margin: "8px 0", fontSize: 13 }}>
                    <legend style={{ fontWeight: 800, padding: "0 4px" }}>S/N? Spay/neuter status is not recorded</legend>
                    <div style={{ marginBottom: 6 }}>Check the medical record, then choose. This decides the deposit and the agreement.</div>
                    <label style={{ display: "flex", gap: 6, alignItems: "center", minHeight: 28 }}>
                      <input type="radio" name="sn-choice" checked={snChoice === "altered"} onChange={() => chooseSn("altered")} />
                      Already spayed/neutered — no deposit, no agreement
                    </label>
                    <label style={{ display: "flex", gap: 6, alignItems: "center", minHeight: 28 }}>
                      <input type="radio" name="sn-choice" checked={snChoice === "not_altered"} onChange={() => chooseSn("not_altered")} />
                      Not spayed/neutered — deposit and agreement apply
                    </label>
                  </fieldset>
                )}
                {feeRow(
                  "Spay/Neuter Deposit" + (treatAsFixed ? " (already fixed — not applicable)" : ""),
                  includeSnDeposit,
                  setIncludeSnDeposit,
                  snDepositAmt,
                  setSnDepositAmt,
                  treatAsFixed || snChoice === null,
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0" }}>
                  <input
                    className="form-input"
                    placeholder="Other fee description…"
                    value={otherFeeLabel}
                    onChange={(e) => setOtherFeeLabel(e.target.value)}
                    style={{ flex: 1, fontSize: 13 }}
                  />
                  <input
                    type="number"
                    className="form-input"
                    value={otherFeeAmt || ""}
                    onChange={(e) => setOtherFeeAmt(parseFloat(e.target.value) || 0)}
                    placeholder="0.00"
                    style={{ width: 80, textAlign: "right", fontSize: 13 }}
                  />
                </div>
              </div>

              {/* Total */}
              <div style={{ background: totalFees > 0 ? "var(--d-success-bg, #f0fdf4)" : "var(--d-surface-alt, #f8fafc)", border: `1px solid ${totalFees > 0 ? "var(--d-success-edge, #86efac)" : "var(--border)"}`, borderRadius: 6, padding: "10px 14px", marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>Total</span>
                <span style={{ fontWeight: 800, fontSize: 16, fontFamily: "monospace", color: totalFees > 0 ? "var(--d-success-fg, #16a34a)" : "var(--text-muted)" }}>
                  ${totalFees.toFixed(2)}
                </span>
              </div>

              {/* Payment method */}
              <F label="Payment Method">
                <select className="form-select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}
                </select>
              </F>

              {/* Spay/Neuter Agreement */}
              {snChoice === "not_altered" && (
                <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer", padding: "10px 12px", background: "var(--d-warning-bg, #fffbeb)", border: "1px solid var(--d-warning-edge, #fde68a)", borderRadius: 6, marginBottom: 10, fontSize: 13 }}>
                  <input type="checkbox" checked={spayNeuterAgreement} onChange={(e) => setSpayNeuterAgreement(e.target.checked)} style={{ marginTop: 2 }} />
                  <span>Adopter agrees to have the animal spayed/neutered within 30 days of adoption and provide proof to MCAS</span>
                </label>
              )}

              <F label="Conditions / Special Notes">
                <textarea
                  className="form-textarea"
                  rows={2}
                  value={conditions}
                  onChange={(e) => setConditions(e.target.value)}
                  placeholder="Any special conditions, restrictions, or notes for this adoption…"
                />
              </F>

              <F label="Internal Notes">
                <textarea
                  className="form-textarea"
                  rows={2}
                  value={adoptionNotes}
                  onChange={(e) => setAdoptionNotes(e.target.value)}
                  placeholder="Staff notes (not printed on receipt)…"
                />
              </F>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          {step === 1 && (
            <button
              className="btn btn-primary"
              onClick={() => setStep(2)}
              disabled={!isDeparturePersonComplete(selectedAdopter) || !adoptionDate}
            >
              Next: Fees →
            </button>
          )}
          {step === 2 && (
            <>
              <button className="btn btn-secondary" onClick={() => setStep(1)}>← Back</button>
              <button
                className="btn btn-primary"
                style={{ background: "var(--d-success-fill, #16a34a)", borderColor: "var(--d-success-edge, #16a34a)" }}
                onClick={handleProcess}
                disabled={saving || !isDeparturePersonComplete(selectedAdopter) || snChoice === null}
                title={snChoice === null ? "Choose the spay/neuter status first" : undefined}
              >
                {saving ? "Processing…" : snChoice === null ? "Choose spay/neuter status" : "✓ Complete Adoption"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
