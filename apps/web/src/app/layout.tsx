import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./phono.css";
import { AuthProvider } from "@/lib/auth";
import { FeaturesProvider } from "@/lib/features";
import Shell from "@/components/Shell";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "https://syncourse.pages.dev"),
  title: "Syncourse — Discover Courses & Learn",
  description:
    "Discover, track, and enjoy courses, mini-courses, cheat-sheets and roadmaps. Browse trending content, manage your learning, and explore by category on Syncourse.",
  icons: {
    // Tab icons stay transparent and tightly cropped: the padded, dark-backed
    // versions exist for install/home-screen surfaces, where a solid square is
    // required. Using those in the tab made the mark look smaller on a black
    // tile, which read as a branding change.
    icon: [
      { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/favicon-96.png", sizes: "96x96", type: "image/png" },
      { url: "/icons/favicon-192.png", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/icons/favicon-192.png",
    apple: "/icons/apple-touch-icon.png",
  },
  // iOS keeps its own switch for the home-screen app; the manifest covers
  // Android and desktop, and this covers the iPhone/iPad title and status bar.
  appleWebApp: {
    capable: true,
    title: "Syncourse",
    statusBarStyle: "black-translucent",
  },
  openGraph: {
    title: "Syncourse — Learn in sync.",
    description:
      "A curated course library, checked file by file and delivered to your Telegram.",
    images: [{ url: "/social-preview.png", width: 1731, height: 909, alt: "Syncourse — Learn in sync. A curated course library, delivered to your Telegram." }],
    siteName: "Syncourse",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncourse — Learn in sync.",
    description: "A curated course library, checked file by file and delivered to your Telegram.",
    images: ["/social-preview.png"],
  },
};

export const viewport: Viewport = {
  themeColor: "#0e0e0d",
  colorScheme: "dark",
  // Let the layout reach the notch/home-indicator area; the CSS already pads
  // with `env(safe-area-inset-*)`, but those values are zero unless the page
  // opts into `viewport-fit=cover`.
  viewportFit: "cover",
  // The on-screen keyboard should shrink the layout instead of covering the
  // field the reader is typing into (search, support, password).
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        {/* Covers are the heaviest first paint and live on another origin.
            Warming DNS + TLS here saves the first card a full round trip. */}
        <link rel="preconnect" href="https://res.cloudinary.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://res.cloudinary.com" />
        {/* The API moved off Vercel's paused Hobby team to Render (see
            apps/api/Dockerfile). The Vercel host stays in the CSP only as a
            fallback while the old deployments are still reachable. */}
        <link rel="preconnect" href="https://syncourse-api-wqif.onrender.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://syncourse-api-wqif.onrender.com" />
      </head>
      <body>
        <AuthProvider>
          <FeaturesProvider>
            <Shell>{children}</Shell>
          </FeaturesProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
