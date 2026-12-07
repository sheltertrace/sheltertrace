import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { FakeSupabase } from "./helpers/fakeSupabase";

const mail = vi.hoisted(() => ({ sent: [] as { from: string; to: string[]; subject: string; html: string }[], nextId: 0 }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: async (m: { from: string; to: string[]; subject: string; html: string }) => { mail.sent.push(m); return { data: { id: `msg_${++mail.nextId}` }, error: null }; } };
  },
}));
// Session checks are exercised for real in emailLock.test.ts; here every token is an Administrator.
vi.mock("@/lib/courtPacket/serverAuth", () => ({
  verifyStaffSession: async () => true,
  staffSessionAccount: async () => ({ id: "s1", role: "Administrator" }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ download: async () => ({ data: new Blob(["%PDF-1.4"]), error: null }) }) } }),
}));

import { emailFrom, EMAIL_FROM_ADDRESS } from "../lib/email";
import { POST as citation } from "../app/api/send-citation-email/route";
import { POST as volunteerEmail } from "../app/api/send-volunteer-email/route";
import { POST as courtPacket } from "../app/api/court-packet/email/route";
import { requestVolunteerCode } from "../lib/volunteerAuth";
import type { SupabaseClient } from "@supabase/supabase-js";

const root = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sourceFiles = (() => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory()) walk(rel); else if (/\.(tsx?|mjs)$/.test(e.name)) out.push(rel);
    }
  };
  ["app", "components", "lib", "scripts"].forEach(walk);
  return out;
})();
const SENDERS = ["lib/volunteerAuth.ts", "app/api/send-volunteer-email/route.ts", "app/api/send-citation-email/route.ts", "app/api/court-packet/email/route.ts"];

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://example.test/x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });

let logs: string[];
beforeEach(() => {
  Object.assign(mail, { sent: [], nextId: 0 });
  process.env.RESEND_API_KEY = "test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("one sending address", () => {
  it("is noreply@mail.sheltertrace.com with the agency as display name", () => {
    expect(EMAIL_FROM_ADDRESS).toBe("noreply@mail.sheltertrace.com");
    expect(emailFrom()).toBe("Morgan County Animal Services <noreply@mail.sheltertrace.com>");
    expect(emailFrom("Morgan County Animal Services Volunteers")).toBe("Morgan County Animal Services Volunteers <noreply@mail.sheltertrace.com>");
    expect(emailFrom('Evil" <x@y.z>')).toBe("Evil x@y.z <noreply@mail.sheltertrace.com>");
  });
  it("lives only in lib/email.ts", () => {
    expect(sourceFiles.filter((f) => f !== "lib/email.ts" && /resend\.dev|noreply@|mail\.sheltertrace\.com/.test(read(f)))).toEqual([]);
  });
  it("every Resend send uses emailFrom()", () => {
    const callers = sourceFiles.filter((f) => /\.emails\.send\(/.test(read(f)));
    expect(callers.sort()).toEqual([...SENDERS].sort());
    for (const f of SENDERS) {
      const sends = read(f).match(/\.emails\.send\(\{[^]*?from:\s*([^,]+),/g) || [];
      expect(sends.length, f).toBe(1);
      expect(sends[0], f).toMatch(/from:\s*emailFrom\(/);
    }
  });
});

describe("each sender uses it and logs Resend's message id", () => {
  it("citation", async () => {
    const r = await citation(json({ violatorEmail: "v@example.com", violatorName: "V", citationNumber: "C-1", citationDate: "2026-12-07", violations: [] }) as never);
    expect(await r.json()).toEqual({ success: true });
    expect(mail.sent[0].from).toBe("Morgan County Animal Services <noreply@mail.sheltertrace.com>");
    expect(logs.join("\n")).toMatch(/\[send-citation-email\] email accepted by Resend: citation, id msg_1/);
  });
  it("volunteer application email", async () => {
    const r = await volunteerEmail(json({ type: "rejection", applicantEmail: "a@example.com", applicantName: "A" }) as never);
    expect(await r.json()).toEqual({ success: true });
    expect(mail.sent[0].from).toBe("Morgan County Animal Services <noreply@mail.sheltertrace.com>");
    expect(logs.join("\n")).toMatch(/\[send-volunteer-email\] email accepted by Resend: rejection, id msg_1/);
  });
  it("court packet", async () => {
    const r = await courtPacket(json({ to: "court@example.com", path: "calls/1/court-packets/p.pdf", filename: "p.pdf" }, { "x-staff-token": "t" }));
    expect(await r.json()).toEqual({ success: true });
    expect(mail.sent[0].from).toBe("Morgan County Animal Services <noreply@mail.sheltertrace.com>");
    expect(logs.join("\n")).toMatch(/\[court-packet\/email\] email accepted by Resend: court packet, id msg_1/);
  });
  it("volunteer sign-in code, without logging the code or the address", async () => {
    const fake = new FakeSupabase();
    fake.seed("volunteers", [{ id: "V-1", email: "vera@example.com", first_name: "V", last_name: "T", status: "active", handling_level: 1, created_at: "x" }]);
    expect(await requestVolunteerCode(fake as unknown as SupabaseClient, "vera@example.com", "1.2.3.4")).toEqual({ ok: true });
    expect(mail.sent[0].from).toBe("Morgan County Animal Services Volunteers <noreply@mail.sheltertrace.com>");
    const code = /(\d{6})/.exec(mail.sent[0].subject)![1];
    const logged = logs.join("\n");
    expect(logged).toMatch(/\[volunteerAuth\] email accepted by Resend: sign-in code, id msg_1/);
    expect(logged).not.toContain(code);
    expect(logged).not.toContain("vera@example.com");
  });
});
