"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import Modal from "@/components/Modal";
import { useFeatures } from "@/lib/features";

/**
 * The one-time "this just went live" notice.
 *
 * Shown once per release per reader, from the server's unseen-release answer.
 * Dismissing marks it seen; "Take a look" does both and opens the feature. The
 * dialog is deliberately not locked: a reader can always close it, and the bell
 * notification keeps the deep link after the dialog is gone.
 */
export default function FeatureReleaseDialog() {
  const { release, dismissRelease } = useFeatures();
  const router = useRouter();
  const [open, setOpen] = useState(true);

  if (!release || !open) return null;

  const close = async () => {
    setOpen(false);
    await dismissRelease();
  };

  const visit = async () => {
    setOpen(false);
    await dismissRelease();
    if (release.deepLink) router.push(release.deepLink);
  };

  return (
    <Modal
      open={open}
      onClose={() => void close()}
      title="Something new"
      subtitle="Just released on Syncourse"
      width={420}
      footer={
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="btn ghost" onClick={() => void close()}>
            Later
          </button>
          <button type="button" className="btn primary" onClick={() => void visit()}>
            Take a look
          </button>
        </div>
      }
    >
      <div style={{ display: "flex", gap: 14 }}>
        <span
          aria-hidden
          style={{
            flex: "0 0 auto",
            width: 44,
            height: 44,
            borderRadius: 12,
            display: "grid",
            placeItems: "center",
            background: "linear-gradient(135deg, #6d5efc, #22c1a4)",
            color: "#fff",
          }}
        >
          <Sparkles size={22} />
        </span>
        <div>
          <h3 style={{ margin: "0 0 6px", fontSize: 17 }}>{release.title}</h3>
          <p className="muted" style={{ margin: 0 }}>
            {release.body}
          </p>
        </div>
      </div>
    </Modal>
  );
}
