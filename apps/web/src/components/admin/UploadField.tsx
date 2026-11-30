"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { Download, Upload, X } from "lucide-react";
import { post } from "@/lib/api";
import { ACCEPT, humanSize, uploadFile, type UploadKind } from "@/lib/upload";

/**
 * A URL field with a real file picker beside it.
 *
 * Authoring a course means both cases: sometimes the video already lives
 * somewhere and you paste a link, sometimes it is an mp4 on your laptop and
 * there is no link to paste. One field handles both — the picker just writes
 * the resulting URL into the same input, so nothing downstream has to care
 * where the file came from.
 */
export default function UploadField({
  label,
  kind,
  value,
  onChange,
  onMoreFiles,
  placeholder,
  hint,
  preview,
  aside,
  wide = true,
}: {
  label: string;
  kind: UploadKind;
  value: string;
  onChange: (url: string) => void;
  /**
   * Set this and the picker takes a whole selection: the first file fills this
   * field, the rest are handed back for the caller to place. Selecting five
   * images in an attachment row should not silently keep one and drop four.
   */
  onMoreFiles?: (files: File[]) => void;
  placeholder?: string;
  hint?: ReactNode;
  /** Show a thumbnail of the uploaded image, at this pixel size. */
  preview?: { width: number; height: number };
  /** Rendered to the right of the input — the lesson "Free preview" checkbox. */
  aside?: ReactNode;
  wide?: boolean;
}) {
  const inputId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<string>("");
  const [dragOver, setDragOver] = useState(false);
  const [fetching, setFetching] = useState(false);

  const busy = percent !== null || fetching;
  const telegramLink = /^(https?:\/\/)?(t|telegram)\.me\//i.test(value.trim());

  const importFromTelegram = async () => {
    setError("");
    setDone("");
    setFetching(true);
    try {
      const res = await post<{ url: string; fileName: string | null; bytes: number }>(
        "/admin/uploads/telegram",
        { link: value.trim() },
      );
      onChange(res.url);
      setDone(`${res.fileName ?? "Telegram media"} · ${humanSize(res.bytes)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not import that Telegram link");
    } finally {
      setFetching(false);
    }
  };

  const pick = async (file: File) => {
    setError("");
    setDone("");
    setPercent(0);
    try {
      const up = await uploadFile(file, kind, setPercent);
      onChange(up.url);
      setDone(`${file.name} · ${humanSize(up.bytes)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setPercent(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div
      className={wide ? "admin-field admin-field--wide" : "admin-field"}
      onDragOver={(e) => {
        // Only claim a drag that actually carries files; a dragged link or
        // text should still be pasteable into the input.
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragOver(false);
        void pick(e.dataTransfer.files[0]);
      }}
      onPaste={(e) => {
        // A screenshot on the clipboard arrives as a File, not text. Leave a
        // plain URL paste alone so it still lands in the input.
        const file = Array.from(e.clipboardData.files)[0];
        if (!file) return;
        e.preventDefault();
        void pick(file);
      }}
      style={
        dragOver
          ? { outline: "1px dashed var(--adm-accent, #c8a24a)", outlineOffset: 3, borderRadius: 8 }
          : undefined
      }
    >
      <label className="admin-label" htmlFor={inputId}>
        {label}
      </label>
      <div className="admin-uploadrow">
        <input
          id={inputId}
          className="admin-input admin-input--full"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
        {telegramLink && value && (
          <button
            type="button"
            className="admin-btn admin-btn--ghost admin-btn--sm"
            style={{ flexShrink: 0 }}
            onClick={() => void importFromTelegram()}
            disabled={busy}
            title="Fetch this Telegram message and upload its media to Cloudinary"
          >
            {fetching ? "Fetching…" : <Download size={12} />}
            {fetching ? "" : "Fetch"}
          </button>
        )}
        <button
          type="button"
          className="admin-btn admin-btn--ghost admin-btn--sm"
          style={{ flexShrink: 0 }}
          onClick={() => fileRef.current?.click()}
          disabled={busy}
        >
          {percent !== null ? `${percent}%` : <Upload size={12} />}
          {percent !== null ? "" : "Upload"}
        </button>
        {value && !busy && (
          <button
            type="button"
            className="admin-btn admin-btn--quiet admin-btn--icon"
            title="Clear"
            aria-label={`Clear ${label}`}
            onClick={() => {
              onChange("");
              setDone("");
            }}
          >
            <X size={13} />
          </button>
        )}
        {aside}
      </div>

      {busy && (
        <span className="admin-uploadbar" role="progressbar" aria-valuenow={percent ?? 0}>
          <i style={{ width: `${percent}%` }} />
        </span>
      )}

      {preview && value && !busy && (
        <span className="admin-preview" style={{ marginTop: 2 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={value} alt={`${label} preview`} style={{ width: preview.width, height: preview.height }} />
        </span>
      )}

      {error ? (
        <span className="admin-field__hint" style={{ color: "var(--adm-bad)" }}>
          {error}
        </span>
      ) : done ? (
        <span className="admin-field__hint" style={{ color: "var(--adm-good)" }}>
          Uploaded {done}
        </span>
      ) : (
        <span className="admin-field__hint">
          {hint ?? "Drop a file here, paste one from the clipboard, or paste a t.me link and press Fetch."}
        </span>
      )}

      <input
        ref={fileRef}
        type="file"
        accept={ACCEPT[kind]}
        multiple={!!onMoreFiles}
        className="admin-sr"
        tabIndex={-1}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (!files.length) return;
          // Chained rather than concurrent: the extras go up one after this one
          // finishes, so there is a single progress number on screen at a time.
          void pick(files[0]).then(() => {
            if (files.length > 1) onMoreFiles?.(files.slice(1));
          });
        }}
      />
    </div>
  );
}
