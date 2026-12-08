import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  cleanEmail, forgetEmail, getRememberedEmail, rememberEmail, REMEMBERED_EMAIL_KEY,
} from "../lib/volunteerRememberedEmail";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.has(k) ? this.data.get(k)! : null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
}
// Safari private browsing and disabled storage: every call throws.
const throwing = {
  getItem: () => { throw new Error("SecurityError"); },
  setItem: () => { throw new Error("QuotaExceededError"); },
  removeItem: () => { throw new Error("SecurityError"); },
};

describe("remembered email", () => {
  it("stores, reads back and forgets only the email address", () => {
    const s = new MemoryStorage();
    rememberEmail("  vera@example.com ", s);
    expect([...s.data.entries()]).toEqual([[REMEMBERED_EMAIL_KEY, "vera@example.com"]]);
    expect(getRememberedEmail(s)).toBe("vera@example.com");
    forgetEmail(s);
    expect(getRememberedEmail(s)).toBeNull();
    expect(s.data.size).toBe(0);
  });

  it("never stores something that is not an email (a code, a token, junk)", () => {
    const s = new MemoryStorage();
    for (const v of ["123456", "a-session-token-AbC123_xyz", "", "two@a.com three@b.com", `${"x".repeat(250)}@e.com`]) rememberEmail(v, s);
    expect(s.data.size).toBe(0);
  });

  it("ignores a tampered or corrupt stored value", () => {
    const s = new MemoryStorage();
    s.setItem(REMEMBERED_EMAIL_KEY, "<script>alert(1)</script>");
    expect(getRememberedEmail(s)).toBeNull();
    expect(cleanEmail(42)).toBeNull();
  });

  it("private browsing: storage that throws never breaks sign-in", () => {
    expect(() => rememberEmail("vera@example.com", throwing)).not.toThrow();
    expect(getRememberedEmail(throwing)).toBeNull();
    expect(() => forgetEmail(throwing)).not.toThrow();
  });

  it("no storage at all (server render) is nothing remembered", () => {
    expect(getRememberedEmail(null)).toBeNull();
    expect(() => rememberEmail("vera@example.com", null)).not.toThrow();
  });
});

describe("the portal page uses it as specified", () => {
  const root = path.resolve(__dirname, "..");
  const page = readFileSync(path.join(root, "app/volunteer/page.tsx"), "utf8");
  // The body of `const <name> = async (...) => { ... };` (two-space indented component members).
  const fn = (name: string) => {
    const m = new RegExp(`const ${name} = (async )?\\([^)]*\\) => \\{[\\s\\S]*?\\n  \\};`).exec(page);
    if (!m) throw new Error(`${name} not found`);
    return m[0];
  };

  it("a successful sign-in remembers the email, and only after the code is accepted", () => {
    const verify = fn("verifyCode");
    expect(verify).toMatch(/if \(msg\) \{ setError\(msg\); return; \}[\s\S]*rememberEmail\(email\)/);
  });
  it("\"Not you?\" and \"Sign out everywhere\" forget it; plain sign-out does not", () => {
    expect(fn("notYou")).toMatch(/forgetEmail\(\)/);
    expect(fn("signOutEverywhere")).toMatch(/forgetEmail\(\)/);
    expect(fn("signOut")).not.toMatch(/forgetEmail|removeItem|localStorage/);
    expect(page).toMatch(/Not you\?/);
  });
  it("Sign out is a small link, not the primary button", () => {
    expect(page).not.toMatch(/style=\{primary\([^)]*\)\}[^>]*onClick=\{signOut\}/);
    expect(page).toMatch(/style=\{smallLink\}[^>]*onClick=\{signOut\}/);
  });
  it("no volunteer page or module touches localStorage except the remembered-email module", () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(path.join(root, d), { withFileTypes: true })) {
        const rel = path.posix.join(d, e.name);
        if (e.isDirectory()) walk(rel); else if (/\.tsx?$/.test(e.name)) files.push(rel);
      }
    };
    ["app/volunteer", "app/api/volunteer"].forEach(walk);
    files.push(...readdirSync(path.join(root, "lib")).filter((f) => /^volunteer.*\.ts$/.test(f)).map((f) => `lib/${f}`));
    const users = files.filter((f) => /localStorage|sessionStorage/.test(readFileSync(path.join(root, f), "utf8")));
    expect(users).toEqual(["lib/volunteerRememberedEmail.ts"]);
  });
});
