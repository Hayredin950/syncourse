import type { Metadata } from "next";
import ProfilePage from "./page-client";

/**
 * Public reader profile.
 *
 * The build is a static export, so one file has to exist for this route. The
 * smart 404 renders any other handle (`/u/<name>`) with the same component, so
 * a profile created after the last build still opens without a redeploy.
 */
export function generateStaticParams() {
  return [{ username: "profile" }];
}

export const metadata: Metadata = {
  title: "Reader profile — Syncourse",
  description: "Courses, reviews and shelves shared by a Syncourse reader.",
  // A profile is personal, not a catalogue page: let a shared link work, but do
  // not ask search engines to index every reader.
  robots: { index: false, follow: true },
};

export default function ProfileRoute() {
  return <ProfilePage />;
}
