import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Syncourse Premium — two course downloads a month and member pricing",
  description:
    "Syncourse Premium lets you browse the whole catalogue, includes two course downloads a month with 99 ETB rentals and member prices on extra courses, delivers files through the Telegram bot, and adds certificates, a larger AI quota and 7-day early access. Plans from one month.",
  alternates: { canonical: "/premium" },
};

export default function PremiumLayout({ children }: { children: React.ReactNode }) {
  return children;
}
