// Which outcome dates the GDA matrix may count. Pure, so it can be tested.
import type { Animal, DepartureReceipt } from "./types";
import { localDate } from "./utils";

export interface DatedOutcome { animalId: string; type: string; date: string; euthReason?: string }

// Deaths come from the animal record and the date of death, never from a
// receipt: receipts carry the date someone did the data entry, and re-recording
// a death creates a second one.
export function deathOutcomes(animals: Animal[]): DatedOutcome[] {
  return animals.flatMap((a): DatedOutcome[] => {
    if (a.status === "Died in Care" && a.death_date) return [{ animalId: a.id, type: "Died in Care", date: a.death_date }];
    // A death corrected to euthanasia.
    if (a.status === "Euthanized" && a.death_recorded_at && (a.euthanasia?.date || a.death_date)) {
      return [{ animalId: a.id, type: "Euthanasia", date: (a.euthanasia?.date || a.death_date) as string, euthReason: a.euthanasia?.reason }];
    }
    return [];
  });
}

// Every other receipt, dated by the local calendar day it happened on.
// Died-type receipts are dropped (above), and so are euthanasia receipts of an
// animal whose death record already decides its outcome.
export function receiptOutcomes(receipts: DepartureReceipt[], animals: Animal[]): DatedOutcome[] {
  const decided = new Set(deathOutcomes(animals).map((d) => d.animalId));
  return receipts
    .filter((r) => r.animal_id && r.departure_date)
    .filter((r) => !/died/i.test(r.departure_type))
    .filter((r) => !(decided.has(r.animal_id) && /euth/i.test(r.departure_type)))
    .map((r) => ({ animalId: r.animal_id, type: r.departure_type, date: localDate(r.departure_date) }));
}

export function inPeriod(o: { date: string }, start: string, end: string): boolean {
  return o.date >= start && o.date <= end;
}
