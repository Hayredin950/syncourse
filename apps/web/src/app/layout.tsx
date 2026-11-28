import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./phono.css";
import { AuthProvider } from "@/lib/auth";
import Shell from "@/components/Shell";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "https://syncourse.pages.dev"),
  title: "Syncourse — Discover Courses & Learn",
  description:
    "Discover, track, and enjoy courses, mini-courses, cheat-sheets and roadmaps. Browse trending content, manage your learning, and explore by category on Syncourse.",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/logo.png",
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
    title: "Syncourse — Learn anything, stay in sync.",
    description:
      "Watch anywhere, keep your progress in sync. Courses, mini-courses, cheat-sheets and roadmaps.",
    images: [{ url: "/social-preview.png", width: 1731, height: 909, alt: "Syncourse — Learn anything, stay in sync." }],
    siteName: "Syncourse",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Syncourse — Learn anything, stay in sync.",
    description: "Watch anywhere, keep your progress in sync.",
    images: ["/social-preview.png"],
  },
};

export const viewport: Viewport = {
  themeColor: "#0e0e0d",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <Shell>{children}</Shell>
        </AuthProvider>
      </body>
    </html>
  );
}
