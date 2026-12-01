"use client";
import { useState, useEffect, useCallback, createContext, useContext } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import Image from "next/image";
import { useAuth, useTheme } from "@/app/providers";
import { fetchClinicClients } from "@/lib/clinicData";
import type { ClinicClient } from "@/lib/clinicTypes";
import { fetchLinksForClinic, type ClinicShelterLink } from "@/lib/clinicShelterLink";

interface ClinicContextValue {
  clients: ClinicClient[];
  selectedClientId: string | null;
  selectedClient: ClinicClient | null;
  setSelectedClientId: (id: string | null) => void;
  refreshClients: () => void;
  shelterLinks: ClinicShelterLink[];
  isShelterMode: boolean;
  activeShelterLink: ClinicShelterLink | null;
}

const ClinicContext = createContext<ClinicContextValue>({
  clients: [], selectedClientId: null, selectedClient: null,
  setSelectedClientId: () => {}, refreshClients: () => {},
  shelterLinks: [], isShelterMode: false, activeShelterLink: null,
});

export function useClinic() { return useContext(ClinicContext); }

const NAV_ITEMS = [
  { href: "/clinic-portal",              label: "Dashboard",           icon: "🏠" },
  { href: "/clinic-portal/clients",      label: "County Clients",      icon: "🏛️" },
  { href: "/clinic-portal/animals",      label: "Animals",             icon: "🐾" },
  { href: "/clinic-portal/customers",    label: "Customers",           icon: "👤" },
  { href: "/clinic-portal/appointments", label: "Appointments",        icon: "📅" },
  { href: "/clinic-portal/past-visits",  label: "Past Visits",         icon: "🗂️" },
  { href: "/clinic-portal/medical",      label: "Medical Records",     icon: "💊" },
  { href: "/clinic-portal/procedures",   label: "Procedures",          icon: "🔬" },
  { href: "/clinic-portal/invoices",     label: "Invoicing & Billing", icon: "💰" },
  { href: "/clinic-portal/email",        label: "Email",               icon: "📧" },
  { href: "/clinic-portal/documents",    label: "Documents & Reports", icon: "📄" },
  { href: "/clinic-portal/team",         label: "My Team",             icon: "👥" },
  { href: "/clinic-portal/medications",   label: "Medications",         icon: "💊" },
  { href: "/clinic-portal/settings",     label: "Clinic Settings",     icon: "⚙️" },
  { href: "/clinic-portal/profile",      label: "My Profile",          icon: "👤" },
];

export default function ClinicShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout, loading } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [clients, setClients] = useState<ClinicClient[]>([]);
  const [shelterLinks, setShelterLinks] = useState<ClinicShelterLink[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const loadClients = useCallback(async () => {
    if (!user?.platform_customer_id) return;
    const c = await fetchClinicClients(user.platform_customer_id);
    setClients(c);
    const links = await fetchLinksForClinic(user.platform_customer_id);
    setShelterLinks(links);
  }, [user?.platform_customer_id]);

  useEffect(() => {
    if (user) {
      console.log("[clinic] scope:", user.platform_customer_id, "user:", user.id);
    }
    loadClients();
  }, [user, loadClients]);

  const selectedClient = selectedClientId ? clients.find((c) => c.id === selectedClientId) || null : null;
  const activeShelterLink = selectedClientId ? shelterLinks.find((l) => l.id === selectedClientId) || null : null;
  const isShelterMode = !!activeShelterLink;

  if (loading) return null;
  if (!user) {
    router.replace("/login");
    return null;
  }

  // Every clinic_* query/write is scoped by platform_customer_id, shared by
  // everyone at the clinic — an account without one would otherwise be
  // siloed from (or invisible to) the rest of its clinic. Block instead of
  // silently falling back to the per-user id, which is exactly the bug this
  // scoping model exists to prevent.
  if (!user.platform_customer_id) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: "var(--d-surface-alt, #f8fafc)", padding: 24 }}>
        <div style={{ textAlign: "center", maxWidth: 420 }}>
          <div style={{ fontSize: 32, marginBottom: 12 }}>⚠️</div>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>Account Not Linked to a Clinic</div>
          <div style={{ fontSize: 13, color: "var(--d-text-muted, #64748b)", marginBottom: 16 }}>
            Your account (<strong>{user.username}</strong>) isn&apos;t linked to a clinic yet, so no clinic records can be shown. Contact an administrator to set your Platform Customer in Super Admin.
          </div>
          <button className="btn btn-secondary btn-sm" onClick={logout}>Log Out</button>
        </div>
      </div>
    );
  }

  return (
    <ClinicContext.Provider value={{ clients, selectedClientId, selectedClient, setSelectedClientId, refreshClients: loadClients, shelterLinks, isShelterMode, activeShelterLink }}>
      <div style={{ display: "flex", minHeight: "100vh" }}>
        {/* Sidebar */}
        <nav style={{
          width: 240, background: "var(--d-navy-fill, #1a3a6b)", color: "#fff", display: "flex", flexDirection: "column",
          position: "fixed", top: 0, left: 0, bottom: 0, zIndex: 100,
          transform: sidebarOpen ? "translateX(0)" : undefined,
        }} className={`clinic-sidebar${sidebarOpen ? " open" : ""}`}>
          {/* Logo */}
          <div style={{ padding: "14px 16px", borderBottom: "1px solid rgba(255,255,255,0.1)", display: "flex", alignItems: "center", gap: 10 }}>
            <Image src="/logo.jpg" alt="ShelterTrace" width={36} height={36} style={{ borderRadius: 6, background: "var(--d-surface-alt, #ececec)", padding: 2 }} />
            <div>
              <div style={{ fontSize: 14, fontWeight: 800 }}>ShelterTrace</div>
              <div style={{ fontSize: 10, color: "#93c5fd" }}>Clinic Portal</div>
            </div>
          </div>

          {/* Client Switcher */}
          <div style={{ padding: "10px 12px", borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
            <div style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "var(--d-on-fill, rgba(255,255,255,0.4))", marginBottom: 4 }}>County Client</div>
            <select
              value={selectedClientId || ""}
              onChange={(e) => setSelectedClientId(e.target.value || null)}
              style={{ width: "100%", padding: "6px 8px", borderRadius: 6, border: "1px solid rgba(255,255,255,0.2)", background: "rgba(255,255,255,0.1)", color: "#fff", fontSize: 12, fontWeight: 600 }}
            >
              <option value="" style={{ color: "var(--d-text, #000)" }}>All Counties</option>
              {clients.filter((c) => c.active).map((c) => (
                <option key={c.id} value={c.id} style={{ color: "var(--d-text, #000)" }}>{c.county_name}</option>
              ))}
              {shelterLinks.length > 0 && <option disabled style={{ color: "var(--d-text-muted, #999)" }}>── Linked Shelters ──</option>}
              {shelterLinks.map((l) => (
                <option key={l.id} value={l.id} style={{ color: "var(--d-text, #000)" }}>🏠 {l.shelter_name}</option>
              ))}
            </select>
          </div>

          {/* Nav items */}
          <div style={{ flex: 1, overflow: "auto", padding: "8px 0" }}>
            {NAV_ITEMS.map((item) => {
              const isActive = item.href === "/clinic-portal"
                ? pathname === "/clinic-portal"
                : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setSidebarOpen(false)}
                  style={{
                    display: "flex", alignItems: "center", gap: 10,
                    padding: "9px 16px", fontSize: 13, fontWeight: isActive ? 700 : 400,
                    color: isActive ? "#fff" : "rgba(255,255,255,0.7)",
                    background: isActive ? "rgba(255,255,255,0.12)" : "transparent",
                    textDecoration: "none", borderLeft: isActive ? "3px solid var(--d-info-edge, #38bdf8)" : "3px solid transparent",
                    transition: "all 0.12s",
                  }}
                >
                  <span style={{ fontSize: 15, width: 20, textAlign: "center" }}>{item.icon}</span>
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>

          {/* User */}
          <div style={{ padding: "12px 16px", borderTop: "1px solid rgba(255,255,255,0.1)", display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user.firstName} {user.lastName}</div>
              <div style={{ fontSize: 10, color: "var(--d-on-fill, rgba(255,255,255,0.5))" }}>{user.role}</div>
            </div>
            <button onClick={toggleTheme} style={{ background: "none", border: "none", color: "var(--d-on-fill, rgba(255,255,255,0.5))", cursor: "pointer", fontSize: 14 }} title="Toggle theme">
              {theme === "dark" ? "☀️" : "🌙"}
            </button>
            <button onClick={logout} style={{ background: "none", border: "none", color: "var(--d-on-fill, rgba(255,255,255,0.5))", cursor: "pointer", fontSize: 15 }} title="Sign out">
              ⏻
            </button>
          </div>
        </nav>

        {/* Main */}
        <main style={{ flex: 1, marginLeft: 240, minHeight: "100vh" }}>
          {/* County / Shelter banner */}
          {isShelterMode && activeShelterLink ? (
            <div style={{ background: "var(--d-success-fill, #15803d)", color: "#fff", padding: "6px 24px", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
              <span>🏠</span>
              <span>Linked Shelter: {activeShelterLink.shelter_name}</span>
              <span style={{ fontSize: 10, opacity: 0.8, marginLeft: 8, background: "rgba(255,255,255,0.2)", padding: "1px 8px", borderRadius: 10 }}>{activeShelterLink.access_level} access</span>
            </div>
          ) : selectedClient ? (
            <div style={{ background: "var(--d-info-fill, #0369a1)", color: "#fff", padding: "6px 24px", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 8 }}>
              <span>🏛️</span>
              <span>{selectedClient.county_name}{selectedClient.agency_name ? ` — ${selectedClient.agency_name}` : ""}</span>
            </div>
          ) : null}

          {/* Mobile header */}
          <div className="clinic-mobile-header" style={{ display: "none", padding: "10px 16px", background: "var(--d-navy-fill, #1a3a6b)", color: "#fff", alignItems: "center", justifyContent: "space-between" }}>
            <button onClick={() => setSidebarOpen(!sidebarOpen)} style={{ background: "none", border: "none", color: "#fff", fontSize: 20, cursor: "pointer" }}>☰</button>
            <span style={{ fontWeight: 700, fontSize: 14 }}>ShelterTrace Clinic</span>
            <div style={{ width: 24 }} />
          </div>

          <div style={{ padding: "20px 24px" }}>
            {children}
          </div>
        </main>
      </div>

      <style>{`
        @media (max-width: 768px) {
          .clinic-sidebar { transform: translateX(-100%); transition: transform 0.2s ease; }
          .clinic-sidebar.open { transform: translateX(0) !important; }
          .clinic-mobile-header { display: flex !important; }
          main { margin-left: 0 !important; }
        }
      `}</style>
    </ClinicContext.Provider>
  );
}
