import type { Metadata } from "next";

// The officer app is the only page that links /manifest.json (scope /officer-app).
// page.tsx is a client component, so the metadata lives here.
export const metadata: Metadata = {
  manifest: "/manifest.json",
};

export default function OfficerAppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
