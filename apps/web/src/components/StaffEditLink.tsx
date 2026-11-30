"use client";

import Link from "next/link";
import { Pencil } from "lucide-react";
import { useAuth } from "@/lib/auth";

/**
 * A staff-only shortcut from a public page to the admin row that owns it.
 *
 * Hiding this link is a convenience, never the security boundary: every admin
 * write endpoint calls `assertStaff`, so a reader who types the URL still gets a
 * 403. `from` carries the public page back so the editor returns where they were.
 */
export default function StaffEditLink({
  href,
  label = "Edit",
  className = "btn ghost",
}: {
  href: string;
  label?: string;
  className?: string;
}) {
  const { user } = useAuth();
  if (!user?.isStaff) return null;
  return (
    <Link href={href} className={className}>
      <Pencil size={13} /> {label}
    </Link>
  );
}
