"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/app/providers";
import { canManageVolunteers } from "@/lib/volunteerRoster";

// Every page under /volunteers shows volunteers' phone numbers and emergency
// contacts. Nothing renders, and no page loads data, until the signed-in
// account holds an allowed role. Volunteers use /volunteer and /volunteer-clock.
export default function VolunteersLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const allowed = !loading && canManageVolunteers(user);
  useEffect(() => {
    if (!loading && !canManageVolunteers(user)) router.replace(user ? "/dashboard" : "/login");
  }, [loading, user, router]);
  return allowed ? <>{children}</> : null;
}
