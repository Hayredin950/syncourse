import type { MetadataRoute } from "next";

/**
 * Web app manifest.
 *
 * The download page already promised "installable as a PWA", but the site had
 * no manifest and no service worker, so browsers never offered the install.
 * This is the missing half: a standalone display mode, a start URL, and two
 * square icons. The worker in `public/sw.js` is a pass-through — it makes the
 * app installable without caching pages, so a deploy is never masked by an old
 * copy of the site.
 */
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Syncourse — Discover Courses & Learn",
    short_name: "Syncourse",
    description:
      "Courses, mini-courses, cheat-sheets, notes and roadmaps. Keep your progress in sync across the web and the app.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0e0e0d",
    theme_color: "#0e0e0d",
    orientation: "portrait-primary",
    categories: ["education", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
