"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import Image from "next/image";
import { useState, useEffect, useCallback } from "react";
import { useAuth, useTheme } from "@/app/providers";
import { hasPermission } from "@/lib/auth";
import { canManageVolunteers } from "@/lib/volunteerRoster";
import { fetchUnreadCount } from "@/lib/messages";
import { countNewCitizenReports, countNewWitnessStatements } from "@/lib/data";
import { IS_DEMO, resetDemoData } from "@/lib/demo";
import { supabase } from "@/lib/supabase";

interface NavItem {
  href: string;
  label: string;
  perm: string;
  icon: string;
  /** Also requires an allowed role, whatever the permissions say. */
  gate?: (user: { role?: string | null } | null) => boolean;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    section: "Shelter",
    items: [
      { href: "/dashboard", label: "Dashboard",   perm: "dashboard", icon: "⊞"  },
      { href: "/animals",  label: "Animals",     perm: "animals",   icon: "🐾" },
      { href: "/kennels",  label: "Kennels",     perm: "kennels",   icon: "🏠" },
      { href: "/medical",  label: "Medical",     perm: "medical",   icon: "💊" },
      { href: "/clinic",   label: "Clinic",      perm: "animals",   icon: "💉" },
    ],
  },
  {
    section: "Field",
    items: [
      { href: "/dispatch",        label: "Dispatch",        perm: "dispatch", icon: "📡" },
      { href: "/citizen-reports", label: "Citizen Reports",  perm: "dispatch", icon: "🌐" },
      { href: "/witness-statements", label: "Witness Statements", perm: "dispatch", icon: "✍️" },
      { href: "/field-ops",       label: "Field Ops",        perm: "dispatch", icon: "🚓" },
      { href: "/citations",       label: "Citations",        perm: "dispatch", icon: "📋" },
      { href: "/bite-reports",    label: "Bite Reports",     perm: "dispatch", icon: "🦷" },
      { href: "/court",           label: "Court Portal",     perm: "court",    icon: "⚖️" },
      { href: "/ordinances",      label: "Ordinances",       perm: "dispatch", icon: "📖" },
    ],
  },
  {
    section: "Outcomes",
    items: [
      { href: "/adoptions", label: "Adoptions",   perm: "adoptions", icon: "🏡" },
      { href: "/foster",    label: "Foster Care", perm: "foster",    icon: "❤️" },
      { href: "/transfers", label: "Transfers",   perm: "animals",   icon: "🚌" },
    ],
  },
  {
    section: "Operations",
    items: [
      { href: "/messages",           label: "Messages",    perm: "dashboard",  icon: "💬" },
      { href: "/drug-log",          label: "Drug Log",    perm: "admin",      icon: "💉" },
      { href: "/receipts",          label: "Receipts",    perm: "receipts",   icon: "🧾" },
      { href: "/people",            label: "Search",      perm: "people",     icon: "🔍" },
      { href: "/lost-found-admin",  label: "Lost & Found",  perm: "animals",   icon: "🔎" },
      { href: "/pet-licenses",      label: "Pet Licenses",  perm: "animals",   icon: "🪪" },
      { href: "/forms",      label: "Forms",      perm: "dispatch",   icon: "📝" },
      { href: "/volunteers", label: "Volunteers", perm: "volunteers", icon: "🙋", gate: canManageVolunteers },
      { href: "/reports",    label: "Reports",    perm: "reports",    icon: "📊" },
      { href: "/admin",           label: "Admin",              perm: "admin",      icon: "⚙️" },
      { href: "/admin/medications", label: "Medication Library",  perm: "medical",    icon: "💊" },
    ],
  },
];

interface SidebarProps {
  open?: boolean;
  onClose?: () => void;
}

export default function Sidebar({ open, onClose }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [sidebarResetting, setSidebarResetting] = useState(false);

  const handleLogout = useCallback(async () => {
    console.log("[Sidebar] sign-out clicked — IS_DEMO:", IS_DEMO);
    if (IS_DEMO) {
      console.log("[Sidebar] calling resetDemoData...");
      setSidebarResetting(true);
      try { await resetDemoData(supabase); } catch (e) { console.error("[Sidebar] Demo reset error:", e); }
      setSidebarResetting(false);
      console.log("[Sidebar] reset complete — logging out");
      logout();
      router.replace("/?reset=1");
      return;
    }
    logout();
  }, [logout, router]);

  if (!user) return null;

  const isAdmin = user.permissions.includes("all");

  // ── Unread message count ──────────────────────────────────────────────────
  const [unreadMsgs, setUnreadMsgs] = useState(0);
  useEffect(() => {
    if (!user?.id) return;
    fetchUnreadCount(user.id).then(setUnreadMsgs).catch(() => {});
    const id = setInterval(() => fetchUnreadCount(user.id).then(setUnreadMsgs).catch(() => {}), 30_000);
    return () => clearInterval(id);
  }, [user?.id]);

  // ── New citizen report count ──────────────────────────────────────────────
  const [newReports, setNewReports] = useState(0);
  useEffect(() => {
    countNewCitizenReports().then(setNewReports).catch(() => {});
    const id = setInterval(() => countNewCitizenReports().then(setNewReports).catch(() => {}), 60_000);
    return () => clearInterval(id);
  }, []);

  // ── New witness statement count ───────────────────────────────────────────
  const [newStatements, setNewStatements] = useState(0);
  useEffect(() => {
    countNewWitnessStatements().then(setNewStatements).catch(() => {});
    const id = setInterval(() => countNewWitnessStatements().then(setNewStatements).catch(() => {}), 60_000);
    return () => clearInterval(id);
  }, []);

  // ── Diagnostic logging — always runs so browser console shows session state ──
  console.log("[sidebar] user.id:", user?.id);
  console.log("[sidebar] user.role:", user?.role);
  console.log("[sidebar] user.permissions:", JSON.stringify(user?.permissions));
  console.log("[sidebar] IS_DEMO env:", process.env.NEXT_PUBLIC_IS_DEMO);
  console.log("[sidebar] isAdmin:", isAdmin);

  // ── Demo bypass — keyed on user.id ONLY (no env var dependency) ────────────
  // This fires even if NEXT_PUBLIC_IS_DEMO wasn't set in the Vercel build,
  // as long as the account has an id starting with "demo-".
  const isDemoUser = (user?.id ?? "").startsWith("demo-");

  const demoOfficerPerms = new Set<string>(["dashboard","dispatch","animals","citations","medical","kennels","reports","people","court","foster","volunteers"]);
  const demoStaffPerms   = new Set<string>(["dashboard","animals","adoptions","receipts","medical","kennels","reports","people","court","foster","volunteers"]);

  function demoPerm(perm: string): boolean {
    if (!user) return false;
    console.log("[sidebar] demoPerm check:", perm, "user.id:", user.id);
    if (user.id === "demo-admin") return true;  // full access unconditionally
    const allowed = user.id === "demo-officer1" ? demoOfficerPerms : demoStaffPerms;
    return perm !== "admin" && allowed.has(perm);
  }

  function canSee(item: NavItem): boolean {
    if (item.gate && !item.gate(user)) return false;
    if (isDemoUser) {
      const result = demoPerm(item.perm);
      console.log("[sidebar] canSee (demo)", item.href, item.perm, "→", result);
      return result;
    }
    if (item.perm === "admin") return isAdmin;
    if (item.perm === "dashboard") return true;
    return hasPermission(user, item.perm);
  }

  return (
    <nav className={`sidebar${open ? " open" : ""}`}>
      <div className="sidebar-logo">
        <Image src="/logo.jpg" alt="ShelterTrace" width={44} height={44} style={{ borderRadius: 8, background: "var(--d-surface-alt, #ececec)", padding: 3 }} />
        <div className="sidebar-brand">
          <div className="sidebar-brand-name">ShelterTrace</div>
          <div className="sidebar-brand-sub">Shelter Data Systems</div>
        </div>
      </div>

      <div className="sidebar-nav">
        {NAV_GROUPS.map((group) => {
          const visible = group.items.filter(canSee);
          if (visible.length === 0) return null;
          return (
            <div key={group.section}>
              <div style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: "0.09em",
                textTransform: "uppercase",
                color: "var(--d-on-fill, rgba(255,255,255,0.32))",
                padding: "14px 12px 4px",
                userSelect: "none",
              }}>
                {group.section}
              </div>
              {visible.map((item) => {
                const isActive = pathname === item.href || (item.href !== "/dashboard" && pathname.startsWith(item.href));
                const msgBadge    = item.href === "/messages"        && unreadMsgs  > 0 ? unreadMsgs  : 0;
                const reportBadge = item.href === "/citizen-reports" && newReports   > 0 ? newReports  : 0;
                const witnessBadge = item.href === "/witness-statements" && newStatements > 0 ? newStatements : 0;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`nav-item${isActive ? " active" : ""}`}
                    onClick={() => onClose?.()}
                    style={{ display: "flex", alignItems: "center", gap: 8 }}
                  >
                    <span style={{ fontSize: 15, width: 20, textAlign: "center", flexShrink: 0 }}>{item.icon}</span>
                    <span style={{ flex: 1 }}>{item.label}</span>
                    {msgBadge > 0 && (
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--d-teal-fill, #0d9488)", color: "#fff", fontSize: 10, fontWeight: 800, borderRadius: 999, minWidth: 18, height: 18, padding: "0 4px" }}>
                        {msgBadge > 99 ? "99+" : msgBadge}
                      </span>
                    )}
                    {reportBadge > 0 && (
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--d-danger-fill, #dc2626)", color: "#fff", fontSize: 10, fontWeight: 800, borderRadius: 999, minWidth: 18, height: 18, padding: "0 4px" }}>
                        {reportBadge > 99 ? "99+" : reportBadge}
                      </span>
                    )}
                    {witnessBadge > 0 && (
                      <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--d-danger-fill, #dc2626)", color: "#fff", fontSize: 10, fontWeight: 800, borderRadius: 999, minWidth: 18, height: 18, padding: "0 4px" }}>
                        {witnessBadge > 99 ? "99+" : witnessBadge}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          );
        })}
      </div>

      {user.is_super_admin && (
        <div style={{ padding: "0 12px 6px" }}>
          <Link href="/superadmin" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--d-on-fill, rgba(255,255,255,0.35))", textDecoration: "none", padding: "4px 6px", borderRadius: 4 }}>
            🔑 Platform Admin
          </Link>
        </div>
      )}
      <div className="sidebar-user">
        <div className="user-avatar">{user.avatar}</div>
        <div className="user-info">
          <div className="user-name">{user.firstName} {user.lastName}</div>
          <div className="user-role">{user.role}</div>
        </div>
        <button
          onClick={toggleTheme}
          className="btn btn-ghost btn-sm"
          style={{ color: "var(--d-on-fill, rgba(255,255,255,0.5))", padding: "4px", fontSize: 15 }}
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        >
          {theme === "dark" ? "☀️" : "🌙"}
        </button>
        <button
          onClick={handleLogout}
          className="btn btn-ghost btn-sm"
          style={{ color: "var(--d-on-fill, rgba(255,255,255,0.5))", padding: "4px", fontSize: 16 }}
          title="Sign out"
          disabled={sidebarResetting}
        >
          ⏻
        </button>
      </div>

      {sidebarResetting && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,41,66,0.95)", zIndex: 9999, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16 }}>
          <div style={{ fontSize: 40 }}>🔄</div>
          <div style={{ color: "#fff", fontSize: 18, fontWeight: 700 }}>Resetting demo environment…</div>
          <div style={{ color: "#93c5fd", fontSize: 14 }}>Please wait a moment.</div>
        </div>
      )}
    </nav>
  );
}
