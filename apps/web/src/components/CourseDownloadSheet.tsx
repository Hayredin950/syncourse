"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Crown, Download, Loader2, Lock, Send } from "lucide-react";
import Modal from "@/components/Modal";
import { get } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { isOpaqueFileName, mediaTitle, plural } from "@/lib/format";
import type { CourseDetail, TelegramFile } from "@/lib/types";

const BOT_USERNAME = "syncourse_bot";
const botLink = (payload: string) => `https://t.me/${BOT_USERNAME}?start=${payload}`;

/**
 * The download list, usable outside the course page.
 *
 * The hover Download button on a course card used to navigate to the detail
 * page and ask the reader to press Download again. This sheet fetches the same
 * files and opens where the reader already is, so the button does what it says.
 */
export function CourseDownloadSheet({
  slug,
  title,
  onClose,
}: {
  slug: string;
  title?: string;
  onClose: () => void;
}) {
  const { isPremium } = useAuth();
  const [course, setCourse] = useState<CourseDetail | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    get<CourseDetail>(`/courses/${slug}`)
      .then((data) => {
        if (alive) setCourse(data);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [slug]);

  // The API redacts file ids for a locked reader; trust its answer rather than
  // the client's plan flag, which cannot see a spent monthly allowance.
  const locked = Boolean(
    course?.isPremium && !(course.access ? course.access.canDownload : isPremium),
  );
  const quota = course?.access?.reason === "quota";
  const files = course?.telegramFiles ?? [];
  const modules = new Set(files.map((f) => f.moduleTitle ?? "__ungrouped__")).size;

  return (
    <Modal
      open
      onClose={onClose}
      title="Available downloads"
      subtitle={
        locked ? (
          <>Premium files unlock with an active Syncourse Premium plan.</>
        ) : (
          <>Delivered by @{BOT_USERNAME} to your Telegram chat. Pick a part or take the whole course.</>
        )
      }
      width={560}
    >
      {failed ? (
        <div className="dark-panel dark-panel--pad" style={{ textAlign: "center" }}>
          <p className="muted" style={{ fontSize: 13 }}>
            We couldn&apos;t load this course&apos;s files. Close this and try again.
          </p>
        </div>
      ) : !course ? (
        <div className="dark-panel dark-panel--pad" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Loader2 size={16} className="animate-spin" />
          <span className="muted" style={{ fontSize: 13 }}>Loading the file list…</span>
        </div>
      ) : locked ? (
        <div className="dark-panel dark-panel--pad" style={{ textAlign: "center" }}>
          <Lock size={26} className="rating" style={{ margin: "0 auto 10px" }} />
          <h3 style={{ margin: "0 0 6px", fontSize: 16 }}>
            {quota ? "Both included downloads are used" : "These files are part of Premium"}
          </h3>
          <p className="muted" style={{ fontSize: 13, margin: "0 auto 16px", maxWidth: 400 }}>
            {quota
              ? `This month's ${course.access?.quota?.limit ?? 2} included downloads are spent. Rent one more until the pass ends, or buy this course at the member price and keep it.`
              : `${plural(files.length, "file")} in ${plural(modules, "module")} unlock with an active plan. Your saved courses and progress stay free.`}
          </p>
          <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            <Link href={`/courses/${course.slug}`} className="btn primary" onClick={onClose}>
              {quota ? "See the real options" : "View the course"}
            </Link>
            {!quota && (
              <Link href="/premium" className="btn" onClick={onClose}>
                <Crown size={14} /> Unlock with Premium
              </Link>
            )}
          </div>
        </div>
      ) : (
        <>
          <a
            href={botLink(`dl_${course.slug}`)}
            target="_blank"
            rel="noreferrer"
            className="dark-panel dark-panel--row"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              border: "1px solid hsl(var(--primary) / .35)",
              background: "hsl(var(--primary) / .08)",
            }}
          >
            <Send size={15} style={{ color: "hsl(var(--primary))" }} />
            <span style={{ flex: 1, fontWeight: 700, fontSize: 13 }}>
              Get the whole course via Telegram
              <span className="muted" style={{ display: "block", fontWeight: 400, fontSize: 11 }}>
                {plural(files.length, "file")} · {plural(modules, "module")}
              </span>
            </span>
            <Download size={14} className="muted" />
          </a>

          {files.length === 0 ? (
            <p className="muted" style={{ fontSize: 13, marginTop: 14 }}>
              No files are attached yet. Open the course page to see the latest status.
            </p>
          ) : (
            <div style={{ marginTop: 14, maxHeight: 360, overflowY: "auto" }}>
              {files.filter((f: TelegramFile) => Boolean(f.id)).map((f: TelegramFile) => (
                <a
                  key={f.id}
                  href={botLink(`dlf_${f.id}`)}
                  target="_blank"
                  rel="noreferrer"
                  className="dark-panel dark-panel--pad-sm"
                  style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 6 }}
                >
                  <Download size={14} className="rating" />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13 }}>
                      {mediaTitle(f, f.moduleTitle ?? `Part ${f.partIndex}`)}
                    </span>
                    <span className="muted mono" style={{ fontSize: 10 }}>
                      {f.moduleTitle ? `${f.moduleTitle} · ` : ""}
                      {f.fileSizeMb ? `${f.fileSizeMb} MB` : "Telegram attachment"}
                    </span>
                    {f.fileName && !isOpaqueFileName(f.fileName) && f.fileName !== mediaTitle(f, "") && (
                      <span className="muted mono" style={{ display: "block", fontSize: 9, opacity: 0.7 }}>
                        {f.fileName}
                      </span>
                    )}
                  </span>
                  <Download size={13} className="muted" />
                </a>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
