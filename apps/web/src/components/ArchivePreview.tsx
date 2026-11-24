"use client";

import { useState } from "react";
import { Archive, ChevronDown, ChevronRight } from "lucide-react";
import type { ArchiveManifest } from "@/lib/types";
import { formatBytes, plural } from "@/lib/format";

const KIND_LABEL: Record<string, string> = {
  video: "video",
  audio: "audio",
  pdf: "PDF",
  image: "image",
  document: "document",
  slides: "slides",
  sheet: "spreadsheet",
  archive: "archive",
  code: "code",
  text: "text",
  other: "file",
};

function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

/**
 * A read-only table of contents for a ZIP, produced by the guard without
 * extracting anything. It answers "what am I actually downloading?" before a
 * multi-hundred-megabyte tap, which is the one thing a file card could not say.
 */
export function ArchivePreview({
  manifest,
  defaultOpen = false,
}: {
  manifest: ArchiveManifest;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const kindLine = manifest.kinds
    .slice(0, 4)
    .map((k) => `${k.count} ${kindLabel(k.label)}`)
    .join(" · ");

  return (
    <div className="archive-preview">
      <button
        type="button"
        className="archive-preview__toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <Archive size={13} />
        <span className="archive-preview__summary">
          <strong>What&rsquo;s inside</strong>
          <span className="muted">
            {" "}
            — {plural(manifest.entryCount, "file")} · {formatBytes(manifest.totalBytes)}
            {kindLine ? ` · ${kindLine}` : ""}
          </span>
        </span>
        {open ? <ChevronDown size={13} className="muted" /> : <ChevronRight size={13} className="muted" />}
      </button>

      {open && (
        <div className="archive-preview__list">
          {manifest.entries.map((entry, i) => (
            <div className="archive-preview__row" key={`${entry.name}-${i}`}>
              <span className="archive-preview__name" title={entry.name}>
                {entry.name}
              </span>
              <span className="archive-preview__meta mono">
                {kindLabel(entry.kind)} · {formatBytes(entry.size)}
              </span>
            </div>
          ))}
          {manifest.truncated && (
            <p className="archive-preview__more">
              Showing the first {manifest.entries.length} of {manifest.entryCount} entries.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
