"use client";

import AssistantChat from "@/components/AssistantChat";
import { MobileHeader } from "@/components/Nav";
import styles from "./assistant.module.css";

/**
 * The full-page assistant. The conversation, storage and status logic live in
 * `AssistantChat` so the floating dock and this page cannot drift apart; the
 * page keeps its own generous header and footer note.
 */
export default function AssistantPage() {
  return (
    <main className={styles.page}>
      <MobileHeader title="Assistant" />
      <div className={styles.inner}>
        <AssistantChat variant="page" syncUrl />
      </div>
    </main>
  );
}
