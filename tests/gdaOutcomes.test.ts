import { describe, it, expect } from "vitest";
import { deathOutcomes, inPeriod, receiptOutcomes } from "../lib/gdaOutcomes";
import { localDate } from "../lib/utils";
import type { Animal, DepartureReceipt } from "../lib/types";

// Late entries, a re-recorded death, and a mistaken euthanasia receipt.
const died = (id: string, death_date: string) => ({ id, status: "Died in Care", death_date, death_recorded_at: "x" }) as Animal;
const animals = [died("A", "2026-07-12"), died("B", "2026-07-19"), died("C", "2026-10-23"), died("D", "2026-10-17"), died("E", "2026-10-18"), died("F", "2026-10-10")];
const rec = (animal_id: string, departure_type: string, departure_date: string) => ({ animal_id, departure_type, departure_date }) as DepartureReceipt;
const receipts = [rec("A", "Died in Care", "2026-07-17T18:25:06Z"), rec("A", "Died in Care", "2026-08-03T13:49:43Z"),
  rec("B", "Euthanasia", "2026-07-20T13:52:46Z"), rec("B", "Died in Care", "2026-07-20T13:54:23Z"), rec("C", "Died in Care", "2026-10-26T14:09:36Z")];
const N = (s: string, e: string, list = animals) => deathOutcomes(list).filter((o) => o.type === "Died in Care" && inPeriod(o, s, e)).length;

describe("GDA line N", () => {
  it.each([["2026-07-01", "2026-07-31", 2], ["2026-08-01", "2026-08-31", 0], ["2026-10-01", "2026-10-31", 4], ["2026-10-01", "2026-10-26", 4],
    ["2026-10-01", "2026-10-18", 3], ["2026-01-01", "2026-12-31", 6]])("%s to %s counts %i", (s, e, n) => { expect(N(s as string, e as string)).toBe(n); });
  it("counts a death on the last day of the period, with no receipt at all", () => { expect(N("2026-10-01", "2026-10-23")).toBe(4); });
  it("receipts of deceased animals contribute nothing", () => { expect(receiptOutcomes(receipts, animals)).toEqual([]); });
  it("moves a death corrected to euthanasia off line N, once", () => {
    const list = [{ ...animals[0], status: "Euthanized", euthanasia: { date: "2026-07-12", reason: "Owner Request" } } as Animal, ...animals.slice(1)];
    expect(N("2026-07-01", "2026-07-31", list)).toBe(1);
    expect(deathOutcomes(list)[0]).toEqual({ animalId: "A", type: "Euthanasia", date: "2026-07-12", euthReason: "Owner Request" });
    expect(receiptOutcomes(receipts, list)).toEqual([]);
  });
  it("leaves ordinary euthanasia receipts alone", () => {
    const e = { id: "e", status: "Euthanized", euthanasia: { date: "2026-07-01" } } as Animal;
    expect(receiptOutcomes([rec("e", "Euthanasia", "2026-07-01T15:00:00Z")], [e])).toHaveLength(1);
  });
});

describe("receipt dates", () => {
  it("includes the last day of the period", () => {
    const [o] = receiptOutcomes([rec("a", "Adoption", "2026-10-31T15:00:00Z")], []);
    expect(inPeriod(o, "2026-10-01", "2026-10-31")).toBe(true);
  });
  it("an evening event stays on its local day", () => {
    expect(receiptOutcomes([rec("a", "Adoption", "2026-11-01T01:30:00Z")], [])[0].date).toBe("2026-10-31");
    expect(localDate(new Date("2026-12-01T01:00:00Z"))).toBe("2026-11-30");
  });
  it("bare dates are not shifted", () => { expect(localDate("2026-10-31")).toBe("2026-10-31"); });
});
