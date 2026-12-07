// The email routes send as Morgan County Animal Services from a verified
// domain, so they must not be usable by anyone without a staff session, must
// not render caller-supplied text as markup, and must not send from the demo.
// The real session check (lib/courtPacket/serverAuth) runs here; only the
// staff_verify_session RPC and Resend are faked.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mail = vi.hoisted(() => ({ sent: [] as { to: string[]; subject: string; html: string }[] }));
const flags = vi.hoisted(() => ({ demo: false }));
// Tokens the fake staff_verify_session accepts, and the role each belongs to.
const SESSIONS: Record<string, string> = {
  "tok-admin": "Administrator",
  "tok-officer": "Officer",
  "tok-aux": "Auxiliary Officer / Volunteer Coordinator",
  "tok-vettech": "Vet Tech",
  "tok-clinic": "Clinic Admin",
  "tok-volunteer": "Volunteer",
};

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: async (m: { to: string[]; subject: string; html: string }) => { mail.sent.push(m); return { data: { id: "msg" }, error: null }; } };
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: async (fn: string, args: { p_token: string }) => {
      if (fn !== "staff_verify_session") return { data: null, error: { message: `unexpected rpc ${fn}` } };
      const role = SESSIONS[args.p_token];
      return { data: role ? { ok: true, account: { id: args.p_token, role } } : { ok: false, error: "invalid" }, error: null };
    },
    storage: { from: () => ({ download: async () => ({ data: new Blob(["%PDF-1.4"]), error: null }) }) },
  }),
}));
vi.mock("@/lib/demo", () => ({ get IS_DEMO() { return flags.demo; } }));

import { POST as citation } from "../app/api/send-citation-email/route";
import { POST as volunteerEmail } from "../app/api/send-volunteer-email/route";
import { POST as courtPacket } from "../app/api/court-packet/email/route";
import { escapeHtml } from "../lib/email";

const req = (body: unknown, token?: string) =>
  new Request("https://example.test/x", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(token !== undefined ? { "x-staff-token": token } : {}) },
  }) as never;

const CITATION = {
  violatorEmail: "v@example.com", violatorName: "Doe, Jane", citationNumber: "C-1", citationDate: "2026-12-07",
  violations: [{ code: "4-1", description: "At large", count: 1 }], fineAmount: 100, dueDate: "2027-01-07",
  courtName: "Magistrate Court", courtAddress: "149 E Jefferson St", courtDate: "2027-01-14", courtTime: "9:00", courtAmPm: "AM",
  officerName: "Officer A", officerBadge: "12", animalInfo: "Brown dog", remarks: "None",
};
const VOLUNTEER = { type: "approval", applicantEmail: "a@example.com", applicantName: "Ann Applicant", pid: "PID-01001", reviewerNotes: "See you Monday" };
const PACKET = { to: "court@example.com", path: "calls/1/court-packets/p.pdf", filename: "p.pdf", callNumber: "26-1", message: "Attached", sentBy: "Staff" };

beforeEach(() => {
  mail.sent = [];
  flags.demo = false;
  process.env.RESEND_API_KEY = "test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("no valid staff session, no email", () => {
  const routes = [
    ["send-citation-email", citation, CITATION],
    ["send-volunteer-email", volunteerEmail, VOLUNTEER],
    ["court-packet/email", courtPacket, PACKET],
  ] as const;
  for (const [name, route, body] of routes) {
    it(`${name}: missing token → 401, nothing sent`, async () => {
      const r = await route(req(body));
      expect(r.status).toBe(401);
      expect(mail.sent).toHaveLength(0);
    });
    it(`${name}: empty, forged or expired token → 401, nothing sent`, async () => {
      for (const t of ["", "tok-forged", "tok-admin.tampered"]) {
        const r = await route(req(body, t));
        expect(r.status, t).toBe(401);
      }
      expect(mail.sent).toHaveLength(0);
    });
  }
  it("a role claimed in the body is ignored", async () => {
    const r = await citation(req({ ...CITATION, role: "Administrator", staffRole: "Administrator" }, "tok-vettech"));
    expect(r.status).toBe(403);
    expect(mail.sent).toHaveLength(0);
  });
});

describe("exact role allowlists", () => {
  it("citation email: Administrator, Officer, Auxiliary Officer / Volunteer Coordinator only", async () => {
    for (const [tok, ok] of [["tok-admin", true], ["tok-officer", true], ["tok-aux", true], ["tok-vettech", false], ["tok-clinic", false], ["tok-volunteer", false]] as const) {
      mail.sent = [];
      const r = await citation(req(CITATION, tok));
      expect(r.status, tok).toBe(ok ? 200 : 403);
      expect(mail.sent.length, tok).toBe(ok ? 1 : 0);
    }
  });
  it("volunteer email: Administrator, Auxiliary Officer / Volunteer Coordinator only", async () => {
    for (const [tok, ok] of [["tok-admin", true], ["tok-aux", true], ["tok-officer", false], ["tok-vettech", false], ["tok-clinic", false], ["tok-volunteer", false]] as const) {
      mail.sent = [];
      const r = await volunteerEmail(req(VOLUNTEER, tok));
      expect(r.status, tok).toBe(ok ? 200 : 403);
      expect(mail.sent.length, tok).toBe(ok ? 1 : 0);
    }
  });
});

// A value that is markup if rendered raw. Its escaped form must appear and the
// raw tag must not, for every field, one field at a time.
const payload = (field: string) => `<a href="https://evil.example/${field}" data-x='${field}'>click</a><script>x</script>`;
const assertInert = (html: string, field: string) => {
  expect(html, field).not.toContain(`<a href="https://evil.example/${field}"`);
  expect(html, field).not.toContain("<script>");
  expect(html, field).toContain(escapeHtml(payload(field)));
};

describe("caller-supplied values render as text, never markup", () => {
  const citationFields = ["violatorName", "citationNumber", "citationDate", "fineAmount", "dueDate", "courtName", "courtAddress", "courtDate", "courtTime", "officerName", "officerBadge", "animalInfo", "remarks"];
  for (const field of citationFields) {
    it(`citation: ${field}`, async () => {
      const r = await citation(req({ ...CITATION, [field]: payload(field) }, "tok-officer"));
      expect(r.status).toBe(200);
      assertInert(mail.sent[0].html, field);
    });
  }
  it("citation: courtAmPm", async () => {
    await citation(req({ ...CITATION, courtTime: "", courtAmPm: payload("courtAmPm") }, "tok-officer"));
    assertInert(mail.sent[0].html, "courtAmPm");
  });
  for (const part of ["code", "description", "count"]) {
    it(`citation: violations[].${part}`, async () => {
      const v = { code: "4-1", description: "At large", count: 1, [part]: payload(part) };
      await citation(req({ ...CITATION, violations: [v] }, "tok-officer"));
      assertInert(mail.sent[0].html, part);
    });
  }
  it("citation: a violations value that is not a list is refused", async () => {
    const r = await citation(req({ ...CITATION, violations: "<b>x</b>" }, "tok-officer"));
    expect(r.status).toBe(400);
    expect(mail.sent).toHaveLength(0);
  });

  for (const type of ["approval", "rejection", "more_info"]) {
    for (const field of ["applicantName", "reviewerNotes", ...(type === "approval" ? ["pid"] : [])]) {
      it(`volunteer ${type}: ${field}`, async () => {
        const r = await volunteerEmail(req({ ...VOLUNTEER, type, [field]: payload(field) }, "tok-aux"));
        expect(r.status).toBe(200);
        assertInert(mail.sent[0].html, field);
      });
    }
  }

  for (const field of ["message", "callNumber", "sentBy"]) {
    it(`court packet: ${field}`, async () => {
      const body = { ...PACKET, [field]: payload(field), ...(field === "callNumber" ? { message: "" } : {}) };
      const r = await courtPacket(req(body, "tok-clinic"));
      expect(r.status).toBe(200);
      assertInert(mail.sent[0].html, field);
    });
  }
});

describe("demo never sends real mail", () => {
  it("citation, volunteer and court packet return success without sending", async () => {
    flags.demo = true;
    for (const [route, body, tok] of [[citation, CITATION, "tok-officer"], [volunteerEmail, VOLUNTEER, "tok-admin"], [courtPacket, PACKET, "tok-admin"]] as const) {
      const r = await route(req(body, tok));
      expect(await r.json()).toMatchObject({ success: true, demo: true });
    }
    expect(mail.sent).toHaveLength(0);
  });
  it("demo is still locked: no session → 401", async () => {
    flags.demo = true;
    expect((await citation(req(CITATION))).status).toBe(401);
    expect((await volunteerEmail(req(VOLUNTEER))).status).toBe(401);
    expect((await courtPacket(req(PACKET))).status).toBe(401);
  });
});
