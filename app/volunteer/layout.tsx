import type { Metadata, Viewport } from "next";

// The volunteer portal installs as its own app ("Volunteer", scope /volunteer),
// separate from the officer app. page.tsx is a client component and cannot
// export metadata, so it lives here. No service worker: the officer app's
// sw.js falls back to /officer-app when offline and must not control this page.
export const metadata: Metadata = {
  title: "ShelterTrace Volunteer",
  manifest: "/volunteer.webmanifest",
  icons: {
    apple: [{ url: "/apple-touch-icon-180.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "Volunteer",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  themeColor: "#16a34a",
};

export default function VolunteerLayout({ children }: { children: React.ReactNode }) {
  return children;
}
