"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Link2, Plus, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { del, get, patch, post } from "@/lib/api";
import type { BotLink, BotLinksHealth } from "@/lib/types";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import ConfirmButton from "@/components/admin/ConfirmButton";

interface Draft {
  label: string;
  url: string;
  kind: BotLink["kind"];
  action: BotLink["action"];
  chatRef: string;
  requireJoin: boolean;
  enabled: boolean;
}

const EMPTY: Draft = {
  label: "",
  url: "",
  kind: "telegram",
  action: "join",
  chatRef: "",
  requireJoin: false,
  enabled: true,
};

const KIND_LABEL: Record<BotLink["kind"], string> = {
  telegram: "Telegram",
  external: "External",
  internal: "On this site",
};

/**
 * Bot links: every button the bot can show, plus the "join before use" gate.
 *
 * The gate is checked server-side with getChatMember, so it needs the channel
 * or group's public @username and the bot must be an administrator there. The
 * health row exists because that permission is the one thing an owner cannot
 * see from Telegram's own UI.
 */
export default function AdminBotLinksPage() {
  const toast = useAdminToast();
  const [rows, setRows] = useState<BotLink[] | null>(null);
  const [health, setHealth] = useState<BotLinksHealth | null>(null);
  const [editing, setEditing] = useState<BotLink | null | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const loadHealth = () =>
    get<BotLinksHealth>("/admin/bot-links/health")
      .then(setHealth)
      .catch(() => setHealth(null));

  const load = () =>
    get<BotLink[]>("/admin/bot-links")
      .then((list) => {
        setRows(list);
        void loadHealth();
      })
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : "Could not load bot links");
        setRows([]);
      });

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (link: BotLink | null) => {
    setEditing(link);
    setDraft(
      link
        ? {
            label: link.label,
            url: link.url,
            kind: link.kind,
            action: link.action,
            chatRef: link.chatRef ?? "",
            requireJoin: link.requireJoin,
            enabled: link.enabled,
          }
        : EMPTY,
    );
  };

  const replace = (saved: BotLink) => {
    setRows((prev) => {
      if (!prev) return [saved];
      const exists = prev.some((r) => r.id === saved.id);
      return exists ? prev.map((r) => (r.id === saved.id ? saved : r)) : [...prev, saved];
    });
  };

  const save = async () => {
    if (!draft.label.trim()) return toast.error("Give the button a label");
    if (!draft.url.trim()) return toast.error("Add the link it should open");
    setSaving(true);
    try {
      const payload = {
        label: draft.label.trim(),
        url: draft.url.trim(),
        kind: draft.kind,
        action: draft.action,
        chatRef: draft.chatRef.trim() || null,
        requireJoin: draft.requireJoin,
        enabled: draft.enabled,
      };
      if (editing) {
        const saved = await patch<BotLink>(`/admin/bot-links/${editing.id}`, payload);
        replace(saved);
        toast.success("Link updated");
      } else {
        const saved = await post<BotLink>("/admin/bot-links", payload);
        replace(saved);
        toast.success("Link added");
      }
      setEditing(undefined);
      void loadHealth();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save that link");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (link: BotLink, field: "enabled" | "requireJoin") => {
    setBusy(link.id);
    try {
      const saved = await patch<BotLink>(`/admin/bot-links/${link.id}`, { [field]: !link[field] });
      replace(saved);
      void loadHealth();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change that link");
    } finally {
      setBusy(null);
    }
  };

  const move = async (link: BotLink, dir: -1 | 1) => {
    if (!rows) return;
    const index = rows.findIndex((r) => r.id === link.id);
    const target = rows[index + dir];
    if (!target) return;
    setBusy(link.id);
    try {
      const [a, b] = await Promise.all([
        patch<BotLink>(`/admin/bot-links/${link.id}`, { position: target.position }),
        patch<BotLink>(`/admin/bot-links/${target.id}`, { position: link.position }),
      ]);
      replace(a);
      replace(b);
      setRows((prev) =>
        prev ? [...prev].sort((x, y) => x.position - y.position || x.createdAt.localeCompare(y.createdAt)) : prev,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not reorder");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (link: BotLink) => {
    setBusy(link.id);
    try {
      await del(`/admin/bot-links/${link.id}`);
      setRows((prev) => (prev ? prev.filter((r) => r.id !== link.id) : []));
      void loadHealth();
      toast.success("Link removed");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove that link");
    } finally {
      setBusy(null);
    }
  };

  const gateCount = useMemo(() => (rows ?? []).filter((r) => r.requireJoin && r.enabled).length, [rows]);
  const unhealthy = (health?.links ?? []).filter((l) => !l.ok);

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Bot links &amp; join gate</h1>
          <p className="page-desc">
            Every channel, group or page the bot offers as a button. Mark one as
            <strong> required</strong> and the bot checks membership with Telegram before it
            serves anything — automatically, the moment the reader opens it again.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button type="button" className="admin-btn admin-btn--primary" onClick={() => open(null)}>
            <Plus size={13} /> Add link
          </button>
        </div>
      </div>

      {unhealthy.length > 0 && (
        <div className="admin-panel" style={{ borderColor: "hsl(var(--destructive) / .45)" }}>
          <div className="admin-panel__head">
            <span className="admin-panel__title" style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
              <ShieldAlert size={15} /> The gate cannot be verified
            </span>
          </div>
          <p className="page-desc" style={{ margin: 0 }}>
            {unhealthy.map((l) => (
              <span key={l.id} style={{ display: "block" }}>
                <strong>{l.label}</strong> — {l.detail ?? "unknown error"}
              </span>
            ))}
            Until this is fixed, readers who tap <em>I joined</em> are let in after a failed
            check. Promote the bot to administrator in the channel or group.
          </p>
        </div>
      )}

      {editing !== undefined && (
        <div className="admin-panel">
          <div className="admin-panel__head">
            <span className="admin-panel__title">{editing ? "Edit link" : "Add link"}</span>
            <button
              type="button"
              className="admin-btn admin-btn--quiet admin-btn--icon"
              onClick={() => setEditing(undefined)}
              aria-label="Close"
            >
              <X size={14} />
            </button>
          </div>
          <div className="admin-form-grid">
            <label className="admin-field">
              <span>Button label</span>
              <input
                value={draft.label}
                onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                placeholder="Join our channel"
              />
            </label>
            <label className="admin-field">
              <span>Type</span>
              <select
                className="admin-select"
                value={draft.kind}
                onChange={(e) => {
                  const kind = e.target.value as BotLink["kind"];
                  setDraft((d) => ({
                    ...d,
                    kind,
                    action: kind === "telegram" ? "join" : "open",
                    requireJoin: kind === "telegram" ? d.requireJoin : false,
                  }));
                }}
              >
                <option value="telegram">Telegram channel / group</option>
                <option value="external">External website</option>
                <option value="internal">Page on this site</option>
              </select>
            </label>
            <label className="admin-field admin-field--wide">
              <span>
                {draft.kind === "telegram"
                  ? "Link or @username"
                  : draft.kind === "internal"
                    ? "Path or app link"
                    : "URL"}
              </span>
              <input
                value={draft.url}
                onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
                placeholder={
                  draft.kind === "telegram"
                    ? "@syncourse1 or https://t.me/syncourse1"
                    : draft.kind === "internal"
                      ? "/premium"
                      : "https://example.com"
                }
              />
            </label>
            <label className="admin-field">
              <span>Action</span>
              <select
                className="admin-select"
                value={draft.action}
                onChange={(e) => setDraft((d) => ({ ...d, action: e.target.value as BotLink["action"] }))}
              >
                <option value="join">Join</option>
                <option value="view">View</option>
                <option value="open">Open</option>
              </select>
            </label>
            <label className="admin-field">
              <span>Chat username for checks (optional)</span>
              <input
                value={draft.chatRef}
                onChange={(e) => setDraft((d) => ({ ...d, chatRef: e.target.value }))}
                placeholder="@syncourse1"
                disabled={draft.kind !== "telegram"}
              />
            </label>
            <label className="admin-field" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={draft.requireJoin}
                disabled={draft.kind !== "telegram"}
                onChange={(e) => setDraft((d) => ({ ...d, requireJoin: e.target.checked }))}
              />
              <span>Required before using the bot</span>
            </label>
            <p className="page-desc admin-field--wide" style={{ margin: 0 }}>
              Only a Telegram channel or group can be required. Telegram can tell the bot who
              joined a chat, but nothing can prove someone opened an external website — so those
              links stay informational and are never shown as a gate.
            </p>
            <label className="admin-field" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
              />
              <span>Show in the bot</span>
            </label>
          </div>
          <div className="admin-form-actions admin-form-actions--sticky">
            <button type="button" className="admin-btn" onClick={() => setEditing(undefined)} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="admin-btn admin-btn--primary" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Add link"}
            </button>
          </div>
        </div>
      )}

      {rows === null ? (
        <div className="admin-skeleton" style={{ height: 180, display: "block" }} />
      ) : rows.length === 0 ? (
        <AdminEmpty
          icon={<Link2 size={18} />}
          title="No bot links yet"
          hint="Add the channel readers should join first. Without a required link the bot serves everyone."
          action={{ label: "Add link", onClick: () => open(null) }}
        />
      ) : (
        <>
          <p className="page-desc" style={{ marginTop: 0 }}>
            {gateCount === 0 ? (
              "No gate is active — the bot serves every reader."
            ) : (
              <>
                <ShieldCheck size={13} style={{ display: "inline", verticalAlign: "-2px" }} /> {gateCount}{" "}
                required link{gateCount === 1 ? "" : "s"}: membership is checked before any service.
              </>
            )}
          </p>
          <div className="admin-card admin-card--flush" style={{ overflowX: "auto" }}>
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Button</th>
                  <th>Type</th>
                  <th>Gate</th>
                  <th>Status</th>
                  <th aria-label="Order" />
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((link, i) => (
                  <tr key={link.id}>
                    <td>
                      <strong>{link.label}</strong>
                      <div className="admin-table__quiet">{link.href}</div>
                    </td>
                    <td>{KIND_LABEL[link.kind] ?? link.kind}</td>
                    <td>
                      {link.requireJoin ? (
                        <button
                          type="button"
                          className="admin-btn admin-btn--ghost admin-btn--sm"
                          onClick={() => void toggle(link, "requireJoin")}
                          disabled={busy === link.id}
                          title="Stop requiring this link"
                        >
                          Required
                        </button>
                      ) : link.kind === "telegram" && link.checkable ? (
                        <button
                          type="button"
                          className="admin-btn admin-btn--quiet admin-btn--sm"
                          onClick={() => void toggle(link, "requireJoin")}
                          disabled={busy === link.id}
                          title="Require joining this link before using the bot"
                        >
                          Require
                        </button>
                      ) : (
                        <span className="admin-table__quiet">—</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="admin-btn admin-btn--quiet admin-btn--sm"
                        onClick={() => void toggle(link, "enabled")}
                        disabled={busy === link.id}
                      >
                        {link.enabled ? "Live" : "Hidden"}
                      </button>
                    </td>
                    <td className="admin-table__actions">
                      <button
                        type="button"
                        className="admin-btn admin-btn--ghost admin-btn--icon"
                        aria-label="Move up"
                        onClick={() => void move(link, -1)}
                        disabled={i === 0 || busy === link.id}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="admin-btn admin-btn--ghost admin-btn--icon"
                        aria-label="Move down"
                        onClick={() => void move(link, 1)}
                        disabled={i === rows.length - 1 || busy === link.id}
                      >
                        <ArrowDown size={13} />
                      </button>
                    </td>
                    <td className="admin-table__actions">
                      <button type="button" className="admin-btn admin-btn--quiet admin-btn--sm" onClick={() => open(link)}>
                        Edit
                      </button>{" "}
                      <ConfirmButton
                        onConfirm={() => remove(link)}
                        busy={busy === link.id}
                        label=""
                        ariaLabel={`Delete ${link.label}`}
                        question="Remove this bot link?"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
