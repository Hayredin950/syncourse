import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Syncourse Premium — premium courses, offline library and downloads",
  description:
    "Syncourse Premium streams every premium course, includes two course downloads a month with 99 ETB extra downloads, saves lessons offline and delivers files through the Telegram bot. Plans from one month.",
  alternates: { canonical: "/premium" },
};

export default function PremiumLayout({ children }: { children: React.ReactNode }) {
  return children;
}
