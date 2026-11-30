"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Link2,
  Megaphone,
  Play,
  RefreshCw,
  ScanLine,
  Send,
  ShieldCheck,
} from "lucide-react";
import { get, post } from "@/lib/api";
import type { AdminGuardRow, AdminGuardSummary, AdminTelegramConsole } from "@/lib/types";
import { relativeTime } from "@/lib/metrics";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import AdminFold from "@/components/admin/AdminFold";
import ConfirmButton from "@/components/admin/ConfirmButton";
import { plural } from "@/lib/format";

/**
 * Telegram bot console — health, account pairing, and the commands that make
 * sense from a browser.
 *
 * The pairing block is the important half. `User.telegramId` is the only join
 * between a Syncourse login and a Telegram account, and without it three things
 * silently do nothing: `/broadcast` has no recipients, a staff account gets no
 * admin rights in the bot unless its numeric id is in TELEGRAM_ADMIN_IDS, and
 * the web cannot attach channel files at all (the bot needs an operator's chat
 * to forward messages through in order to read them).
 *
 * The connect link is signed and short-lived rather than stored, so it is safe
 * to regenerate on every page load and there is no code to type.
 */
export default function AdminTelegramPage() {
  const toast = useAdminToast();
  const [data, setData] = useState<AdminTelegramConsole | null>(null);
  const [error, setError] = useState("");
  const [postingGuide, setPostingGuide] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [scanResult, setScanResult] = useState("");
  const [guard, setGuard] = useState<AdminGuardSummary | null>(null);
  const [guardNote, setGuardNote] = useState("");
  const [pipelineRunning, setPipelineRunning] = useState(false);

  /**
   * Run the whole content pipeline once instead of waiting for the schedules:
   * vault + scan a small batch, publish every settled pack to the channel, and
   * ask the GitHub worker to pick up the archives the Bot API cannot download.
   * Safe to press twice — every step is idempotent.
   */
  const runPipeline = async () => {
    setPipelineRunning(true);
    try {
      const r = await post<{
        guard: { scanned: number; vaulted: number; flagged: number; cleaned: number };
        channel: { checked: number; posted: number; updated: number; skipped: number; failed: number };
        largeDispatched: boolean;
      }>("/admin/pipeline/run");
      const parts = [
        `${r.guard.vaulted} vaulted`,
        `${r.guard.cleaned} cleaned`,
        `${r.guard.flagged} flagged`,
        `channel: ${r.channel.posted} posted, ${r.channel.updated} updated`,
      ];
      if (r.largeDispatched) parts.push("large worker dispatched");
      toast.success(`Pipeline ran — ${parts.join(" · ")}`);
      setGuardNote(parts.join(" · "));
      const next = await get<AdminGuardSummary>("/admin/telegram/guard");
      setGuard(next);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not run the pipeline");
    } finally {
      setPipelineRunning(false);
    }
  };

  const postChannelGuide = async () => {
    setPostingGuide(true);
    try {
      const res = await post<{ posted: boolean; pinned: boolean; reason?: string }>("/admin/channel/welcome");
      if (res.posted) {
        toast.success(res.pinned ? "Channel guide posted and pinned" : "Channel guide posted (pin it manually)");
      } else {
        toast.error(res.reason ?? "Telegram did not accept the post");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not post the channel guide");
    } finally {
      setPostingGuide(false);
    }
  };

  const load = useCallback(() => {
    // Clearing first matters for the retry button: the error branch renders on a
    // truthy `error`, so a successful reload that left it set would still show
    // the failure it just recovered from.
    setError("");
    get<AdminTelegramConsole>("/admin/telegram")
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not reach the bot"));
    // The guard is a separate table; a failure here must not blank the console.
    get<AdminGuardSummary>("/admin/telegram/guard")
      .then(setGuard)
      .catch(() => setGuard(null));
  }, []);

  useEffect(load, [load]);

  const applyReview = async (
    row: AdminGuardRow,
    action: "remove" | "keep" | "replace",
  ) => {
    const key = `review-${row.kind}-${row.id}-${action}`;
    setBusy(key);
    try {
      await post("/admin/telegram/guard/review", {
        kind: row.kind,
        id: row.id,
        action,
      });
      const next = await get<AdminGuardSummary>("/admin/telegram/guard");
      setGuard(next);
      toast.success(
        action === "remove"
          ? "Queued for a targeted re-clean"
          : action === "keep"
            ? "Kept as-is"
            : "Held until you upload a replacement",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update that row");
    } finally {
      setBusy("");
    }
  };

  if (error) {
    return (
      <div>
        <div className="admin-page-head">
          <h1>Telegram bot</h1>
        </div>
        <div className="admin-card">
          <AdminEmpty
            icon={<AlertTriangle size={18} />}
            title="Could not reach the bot"
            hint={error}
            action={{ label: "Try again", onClick: load }}
          />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div>
        <div className="admin-page-head">
          <h1>Telegram bot</h1>
        </div>
        <span className="admin-skeleton" style={{ height: 180, display: "block" }} />
      </div>
    );
  }

  const health = !data.configured
    ? { cls: "admin-status--bad", label: "Not configured" }
    : data.online
      ? { cls: "admin-status--good", label: `Online as @${data.username ?? "bot"}` }
      : { cls: "admin-status--bad", label: "Offline" };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Telegram bot</h1>
          <p className="page-desc">
            The bot delivers course archives that are too big to host here. This page is where you connect your own
            account to it and announce things.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button type="button" className="admin-btn admin-btn--ghost" onClick={load}>
            <RefreshCw size={13} /> Refresh
          </button>
          <button
            type="button"
            className="admin-btn admin-btn--primary"
            onClick={() => void runPipeline()}
            disabled={pipelineRunning}
          >
            <Play size={13} /> {pipelineRunning ? "Running…" : "Run pipeline"}
          </button>
          <button
            type="button"
            className="admin-btn admin-btn--ghost"
            onClick={() => void postChannelGuide()}
            disabled={postingGuide}
          >
            <Megaphone size={13} /> {postingGuide ? "Posting…" : "Post channel guide"}
          </button>
        </div>
      </div>

      <div className="admin-minitiles" style={{ marginBottom: 14 }}>
        <div className="admin-minitile">
          <strong>{data.linkedFiles.toLocaleString("en-US")}</strong>
          <span>Files attached</span>
        </div>
        <div className="admin-minitile">
          <strong>{data.pairedUsers.toLocaleString("en-US")}</strong>
          <span>Connected accounts</span>
        </div>
        <div className="admin-minitile">
          <strong>{data.downloads.toLocaleString("en-US")}</strong>
          <span>Bot downloads</span>
        </div>
      </div>

      <div className="admin-detail-grid">
        <div className="admin-stack">
          <div className="admin-card">
            <h3>Your account</h3>
            {data.paired ? (
              <>
                <p className="admin-status admin-status--good" style={{ marginBottom: 10 }}>
                  <CheckCircle2 size={13} /> Connected
                  {data.telegramUsername ? ` as @${data.telegramUsername}` : ""}
                </p>
                <p className="page-desc" style={{ margin: 0 }}>
                  Attaching and importing files works from any course page. Forward a ZIP to the bot and it shows up
                  there as a waiting file. One ZIP per course is best: split packs (<code>.zip.001</code>,{" "}
                  <code>.002</code>) are joined, cleaned and re-split automatically, while RAR/7z are held for manual
                  review.
                </p>
                <div className="admin-inline" style={{ marginTop: 12 }}>
                  <a
                    className="admin-btn admin-btn--ghost admin-btn--sm"
                    href={data.pairingLink}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Link2 size={12} /> Reconnect another Telegram account
                  </a>
                </div>
              </>
            ) : (
              <>
                <div className="admin-notice admin-notice--warn" role="status" style={{ marginBottom: 12 }}>
                  <AlertTriangle size={14} />
                  <span>
                    <strong>Not connected.</strong> Until you connect, the console cannot attach Telegram files and the
                    bot will not treat you as an admin unless your numeric id is in <code>TELEGRAM_ADMIN_IDS</code>.
                  </span>
                </div>
                <a
                  className="admin-btn admin-btn--primary"
                  href={data.pairingLink}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Send size={13} /> Connect Telegram
                </a>
                <p className="admin-field__hint" style={{ marginTop: 8 }}>
                  Opens the bot with a one-tap Start. The link is single-use and expires in about 10 minutes — refresh
                  this page for a fresh one.
                </p>
              </>
            )}
          </div>

          <div className="admin-card">
            <h3>Group ingestion</h3>
            <p className="page-desc" style={{ marginTop: -4 }}>
              A bot is never sent the messages it posts itself, so a course published as the bot would otherwise be
              invisible to the watcher. Syncourse reads those posts back on a schedule — nothing has to be forwarded by
              hand. Run it now if you just published something.
            </p>
            <div className="admin-inline">
              <button
                type="button"
                className="admin-btn admin-btn--primary admin-btn--sm"
                disabled={busy === "scan"}
                onClick={async () => {
                  setBusy("scan");
                  setScanResult("");
                  try {
                    const r = await post<{
                      ok: boolean;
                      status: string;
                      ingested?: number;
                      cursor?: number;
                      detail?: string;
                    }>("/telegram/scan", { max: 40 });
                    const n = r.ingested ?? 0;
                    const message =
                      r.status === "busy"
                        ? "A scan is already running."
                        : n
                          ? `${n} post${n === 1 ? "" : "s"} imported.`
                          : "No new posts to import.";
                    setScanResult(message);
                    toast.success(message);
                    if (n) load();
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : "Could not scan the group");
                  } finally {
                    setBusy("");
                  }
                }}
              >
                <RefreshCw size={12} /> {busy === "scan" ? "Scanning…" : "Scan the group now"}
              </button>
              {scanResult && <span className="admin-field__hint">{scanResult}</span>}
            </div>
          </div>

          <div className="admin-card">
            <h3>Announcement</h3>
            <p className="page-desc" style={{ marginTop: -4 }}>
              Sends one message to every connected account — {data.pairedUsers.toLocaleString("en-US")} right now.
              There is no undo and no per-user opt-out yet.
            </p>
            <textarea
              className="admin-textarea"
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="New courses just landed…"
            />
            <div className="admin-form-actions" style={{ marginTop: 10 }}>
              <ConfirmButton
                label={`Send to ${plural(data.pairedUsers, "account")}`}
                question="Send this announcement?"
                confirmLabel="Send now"
                className="admin-btn admin-btn--primary"
                icon={false}
                busy={busy === "broadcast"}
                disabled={text.trim().length < 4 || data.pairedUsers === 0}
                onConfirm={async () => {
                  setBusy("broadcast");
                  try {
                    const r = await post<{ sent: number; total: number }>("/admin/telegram/broadcast", {
                      text: text.trim(),
                    });
                    toast.success(`Sent to ${r.sent} of ${r.total} accounts`);
                    setText("");
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : "Could not send that");
                  } finally {
                    setBusy("");
                  }
                }}
              />
              <span className="admin-field__hint">
                <Megaphone size={11} style={{ display: "inline", verticalAlign: -1, marginRight: 4 }} />
                Blocked users are skipped silently.
              </span>
            </div>
          </div>


          <AdminFold
            title="Content guard"
            hint={
              guard
                ? `${guard.vault.covered}/${guard.vault.total} vaulted · ${(guard.courses.flagged ?? 0) + (guard.resources.flagged ?? 0)} flagged`
                : "Not loaded"
            }
            collapseOnPhone
          >
            <p className="page-desc" style={{ marginTop: -4 }}>
              Every attached file gets a second copy in the private vault, so deleting the original group post cannot
              break a download. Files under {guard?.maxMb ?? 19} MB are opened here; larger archives are opened by the
              MTProto worker. Both look for other channels&apos; Telegram links and <code>.url</code> shortcuts, and
              nothing is rewritten until you choose clean.
            </p>
            {!guard ? (
              <p className="admin-field__hint">Could not read the guard summary. Try Refresh.</p>
            ) : (
              <>
                {guard.vaultTarget === "admin-dm" && (
                  <p className="admin-field__hint" style={{ marginBottom: 10 }}>
                    Vault is using the first operator&apos;s DM with the bot. Set <code>TELEGRAM_VAULT_CHAT_ID</code> to
                    a private channel to move the copies out of that chat.
                  </p>
                )}
                {!guard.vaultConfigured && (
                  <div className="admin-notice admin-notice--warn" role="status" style={{ marginBottom: 12 }}>
                    <AlertTriangle size={14} />
                    <span>
                      <strong>Vault is off.</strong> Set <code>TELEGRAM_VAULT_CHAT_ID</code> to a private channel where
                      the bot is an admin. Until then downloads still depend on the source message existing.
                    </span>
                  </div>
                )}
                <div className="admin-minitiles" style={{ marginBottom: 12 }}>
                  <div className="admin-minitile">
                    <strong>{guard.vault.covered.toLocaleString("en-US")}</strong>
                    <span>Vault copies</span>
                  </div>
                  <div className="admin-minitile">
                    <strong>{((guard.courses.pending ?? 0) + (guard.resources.pending ?? 0)).toLocaleString("en-US")}</strong>
                    <span>Waiting to scan</span>
                  </div>
                  <div className="admin-minitile">
                    <strong>{((guard.courses.flagged ?? 0) + (guard.resources.flagged ?? 0)).toLocaleString("en-US")}</strong>
                    <span>Flagged</span>
                  </div>
                  <div className="admin-minitile">
                    <strong>
                      {(
                        (guard.courses.clean ?? 0) +
                        (guard.courses.cleaned ?? 0) +
                        (guard.resources.clean ?? 0) +
                        (guard.resources.cleaned ?? 0)
                      ).toLocaleString("en-US")}
                    </strong>
                    <span>Cleared</span>
                  </div>
                  <div className="admin-minitile">
                    <strong>{guard.review.length.toLocaleString("en-US")}</strong>
                    <span>Needs review</span>
                  </div>
                  <div className="admin-minitile">
                    <strong>{((guard.courses["too-large"] ?? 0) + (guard.resources["too-large"] ?? 0)).toLocaleString("en-US")}</strong>
                    <span>Too large</span>
                  </div>
                  <div className="admin-minitile">
                    <strong>
                      {(
                        (guard.courses.unsupported ?? 0) +
                        (guard.resources.unsupported ?? 0)
                      ).toLocaleString("en-US")}
                    </strong>
                    <span>Not inspectable</span>
                  </div>
                </div>
                <div className="admin-inline">
                  <button
                    type="button"
                    className="admin-btn admin-btn--primary admin-btn--sm"
                    disabled={Boolean(busy) || !guard.vaultConfigured}
                    onClick={async () => {
                      setBusy("guard");
                      setGuardNote("");
                      try {
                        const r = await post<{ scanned: number; flagged: number; cleaned: number; vaulted: number }>(
                          "/admin/telegram/guard/scan",
                          { limit: 3, clean: false },
                        );
                        const message = `${r.scanned} scanned, ${r.vaulted} vaulted, ${r.flagged} flagged.`;
                        setGuardNote(message);
                        toast.success(message);
                        const next = await get<AdminGuardSummary>("/admin/telegram/guard");
                        setGuard(next);
                      } catch (e) {
                        toast.error(e instanceof Error ? e.message : "Could not scan");
                      } finally {
                        setBusy("");
                      }
                    }}
                  >
                    <ScanLine size={12} /> {busy === "guard" ? "Scanning…" : "Scan next 3"}
                  </button>
                  <ConfirmButton
                    label="Scan & clean 3"
                    question="Re-upload flagged archives without their ad shortcuts and promo readmes? The original vault copy is kept."
                    confirmLabel="Scan and clean"
                    className="admin-btn admin-btn--ghost admin-btn--sm"
                    icon={false}
                    busy={busy === "guard-clean"}
                    disabled={Boolean(busy) || !guard.vaultConfigured}
                    onConfirm={async () => {
                      setBusy("guard-clean");
                      setGuardNote("");
                      try {
                        const r = await post<{ scanned: number; flagged: number; cleaned: number }>(
                          "/admin/telegram/guard/scan",
                          { limit: 3, clean: true },
                        );
                        const message = `${r.scanned} scanned, ${r.cleaned} cleaned, ${r.flagged} left flagged.`;
                        setGuardNote(message);
                        toast.success(message);
                        const next = await get<AdminGuardSummary>("/admin/telegram/guard");
                        setGuard(next);
                      } catch (e) {
                        toast.error(e instanceof Error ? e.message : "Could not clean");
                      } finally {
                        setBusy("");
                      }
                    }}
                  />
                  <span className="admin-field__hint">
                    {guardNote ||
                      "A scheduled run scans a few files every 10 minutes; a separate MTProto job opens the archives over 20 MB."}
                  </span>
                </div>
                {guard.review.length > 0 && (
                  <div style={{ marginTop: 16 }}>
                    <h4 style={{ margin: "0 0 4px" }}>Needs review</h4>
                    <p className="admin-field__hint" style={{ marginTop: 0 }}>
                      Cleaned packs stay deliverable. These are the ads that survived the automatic strip, or
                      archives the guard cannot open — remove the named file, accept it, or hold the pack for a
                      replacement.
                    </p>
                    {guard.review.slice(0, 12).map((row) => (
                      <div key={`review-${row.kind}-${row.id}`} className="admin-row">
                        <div className="admin-row__main">
                          <div className="admin-row__title">
                            <AlertTriangle
                              size={12}
                              style={{ display: "inline", verticalAlign: -2, marginRight: 5 }}
                            />
                            {row.title}
                          </div>
                          <div className="admin-row__meta">
                            {row.fileName ?? "file"} · {row.status}
                            {row.findings.length
                              ? ` · ${row.findings
                                  .slice(0, 3)
                                  .map((f) => f.entry ?? f.url ?? f.detail)
                                  .join(", ")}`
                              : ""}
                          </div>
                          {row.entries.length > 0 && (
                            <div className="admin-field__hint">
                              Queued to remove: {row.entries.join(", ")}
                            </div>
                          )}
                        </div>
                        <div className="admin-row__actions">
                          <div className="admin-inline">
                            {row.status !== "unsupported" && (
                              <ConfirmButton
                                label="Remove ad file"
                                question="Remove the named entry from the archive? If it is a real lesson file, that content will be deleted. The original vault copy is kept."
                                confirmLabel="Remove it"
                                className="admin-btn admin-btn--ghost admin-btn--sm"
                                busy={busy === `review-${row.kind}-${row.id}-remove`}
                                disabled={Boolean(busy)}
                                onConfirm={() => applyReview(row, "remove")}
                              />
                            )}
                            <ConfirmButton
                              label={row.status === "unsupported" ? "Approve original" : "Keep as-is"}
                              question={
                                row.status === "unsupported"
                                  ? "The guard cannot open this archive, so it could not be checked for ads. Deliver the original to readers anyway?"
                                  : "Deliver this pack with the leftover ad?"
                              }
                              confirmLabel="Keep and deliver"
                              className="admin-btn admin-btn--ghost admin-btn--sm"
                              confirmClassName="admin-btn admin-btn--primary admin-btn--sm"
                              icon={false}
                              busy={busy === `review-${row.kind}-${row.id}-keep`}
                              disabled={Boolean(busy)}
                              onConfirm={() => applyReview(row, "keep")}
                            />
                            <ConfirmButton
                              label="Replace"
                              question="Hold this pack until you upload a replacement?"
                              confirmLabel="Hold for replacement"
                              className="admin-btn admin-btn--ghost admin-btn--sm"
                              icon={false}
                              busy={busy === `review-${row.kind}-${row.id}-replace`}
                              disabled={Boolean(busy)}
                              onConfirm={() => applyReview(row, "replace")}
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {guard.flagged.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    {guard.flagged.slice(0, 8).map((row) => (
                      <div key={`${row.kind}-${row.id}`} className="admin-row">
                        <div className="admin-row__main">
                          <div className="admin-row__title">
                            <ShieldCheck size={12} style={{ display: "inline", verticalAlign: -2, marginRight: 5 }} />
                            {row.title}
                          </div>
                          <div className="admin-row__meta">
                            {row.fileName ?? "file"} · {row.status}
                            {row.findings.length
                              ? ` · ${row.findings
                                  .slice(0, 3)
                                  .map((f) => f.url ?? f.detail ?? f.entry)
                                  .join(", ")}`
                              : ""}
                          </div>
                        </div>
                        <div className="admin-row__actions">
                          <span className="admin-table__quiet">
                            {row.scannedAt ? relativeTime(row.scannedAt) : "—"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </AdminFold>

          <AdminFold
            title="Recent bot activity"
            hint={`Last ${data.recent.length}`}
            collapseOnPhone
            flush
          >
            {data.recent.length === 0 ? (
              <AdminEmpty
                icon={<Send size={18} />}
                title="Nothing yet"
                hint="Downloads, pairings and broadcasts show up here as the bot handles them."
              />
            ) : (
              <div>
                {data.recent.map((r, i) => (
                  <div key={`${r.at}-${i}`} className="admin-row">
                    <div className="admin-row__main">
                      <div className="admin-row__title">{r.kind}</div>
                      <div className="admin-row__meta">{r.detail}</div>
                    </div>
                    <div className="admin-row__actions">
                      <span className="admin-table__quiet">{relativeTime(r.at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </AdminFold>
        </div>

        <div className="admin-stack">
          <div className="admin-card">
            <h3>Bot</h3>
            <p className={`admin-status ${health.cls}`} style={{ marginBottom: 10 }}>
              {health.label}
            </p>
            <dl className="admin-kv">
              <dt>Username</dt>
              <dd>{data.username ? `@${data.username}` : "—"}</dd>
              <dt>Courses live</dt>
              <dd>{data.courses.toLocaleString("en-US")}</dd>
              <dt>Files attached</dt>
              <dd>{data.linkedFiles.toLocaleString("en-US")}</dd>
              {data.error && (
                <>
                  <dt>Last error</dt>
                  <dd style={{ color: "var(--adm-bad)" }}>{data.error}</dd>
                </>
              )}
            </dl>
          </div>

          <div className="admin-card">
            <h3>How file linking works</h3>
            <ol className="page-desc" style={{ paddingLeft: 18, display: "grid", gap: 6, margin: 0 }}>
              <li>Add the bot to the channel holding the archives — as an admin, if it is a channel.</li>
              <li>Open the course in the console and paste the message link, or forward the file to the bot.</li>
              <li>
                For a whole course posted as parts, use Import with the first and last message ids. Module names and
                part numbers are read from the filenames.
              </li>
              <li>Students tap download on the course page and the bot sends the parts in order.</li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
