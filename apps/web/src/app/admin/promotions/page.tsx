"use client";

import { useEffect, useState } from "react";
import { Megaphone, Plus, X } from "lucide-react";
import { del, get, patch, post } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { Promotion } from "@/lib/types";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import ConfirmButton from "@/components/admin/ConfirmButton";

interface Draft {
  kind: string;
  title: string;
  body: string;
  imageUrl: string;
  linkUrl: string;
  ctaLabel: string;
  placement: string;
  active: boolean;
  startsAt: string;
  endsAt: string;
  frequencyHours: number;
}

const EMPTY: Draft = {
  kind: "promo",
  title: "",
  body: "",
  imageUrl: "",
  linkUrl: "",
  ctaLabel: "",
  placement: "home",
  active: true,
  startsAt: "",
  endsAt: "",
  frequencyHours: 0,
};

function localInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * House promotions and in-house ads.
 *
 * Everything here points at something Syncourse owns. `kind=ad` is labelled
 * "Ad" on the card, so the distinction is honest rather than cosmetic. The
 * frequency cap is enforced in the reader's browser; the server only counts
 * views and clicks.
 */
export default function AdminPromotionsPage() {
  const toast = useAdminToast();
  const [rows, setRows] = useState<Promotion[] | null>(null);
  const [editing, setEditing] = useState<Promotion | null | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    get<Promotion[]>("/admin/promotions")
      .then(setRows)
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : "Could not load promotions");
        setRows([]);
      });

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (promo: Promotion | null) => {
    setEditing(promo);
    setDraft(
      promo
        ? {
            kind: promo.kind,
            title: promo.title,
            body: promo.body ?? "",
            imageUrl: promo.imageUrl ?? "",
            linkUrl: promo.linkUrl ?? "",
            ctaLabel: promo.ctaLabel ?? "",
            placement: promo.placement,
            active: promo.active,
            startsAt: localInput(promo.startsAt),
            endsAt: localInput(promo.endsAt),
            frequencyHours: promo.frequencyHours,
          }
        : EMPTY,
    );
  };

  const save = async () => {
    if (!draft.title.trim()) return toast.error("A title is required");
    setSaving(true);
    try {
      const payload = {
        ...draft,
        startsAt: draft.startsAt ? new Date(draft.startsAt).toISOString() : null,
        endsAt: draft.endsAt ? new Date(draft.endsAt).toISOString() : null,
      };
      if (editing) {
        const saved = await patch<Promotion>(`/admin/promotions/${editing.id}`, payload);
        setRows((p) => (p ? p.map((r) => (r.id === saved.id ? saved : r)) : [saved]));
        toast.success("Promotion updated");
      } else {
        const saved = await post<Promotion>("/admin/promotions", payload);
        setRows((p) => [saved, ...(p ?? [])]);
        toast.success("Promotion created");
      }
      setEditing(undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save that promotion");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (promo: Promotion) => {
    setBusy(promo.id);
    try {
      const saved = await patch<Promotion>(`/admin/promotions/${promo.id}`, { active: !promo.active });
      setRows((p) => (p ? p.map((r) => (r.id === saved.id ? saved : r)) : [saved]));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change that promotion");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (promo: Promotion) => {
    setBusy(promo.id);
    try {
      await del(`/admin/promotions/${promo.id}`);
      setRows((p) => (p ? p.filter((r) => r.id !== promo.id) : []));
      toast.success("Promotion deleted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete that promotion");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Promotions &amp; ads</h1>
          <p className="page-desc">
            Self-hosted banners only — no ad network, no third-party tracking. The reader&apos;s
            browser enforces the frequency cap.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button type="button" className="admin-btn admin-btn--primary" onClick={() => open(null)}>
            <Plus size={13} /> New banner
          </button>
        </div>
      </div>

      {editing !== undefined && (
        <div className="admin-panel">
          <div className="admin-panel__head">
            <span className="admin-panel__title">{editing ? "Edit banner" : "New banner"}</span>
            <button type="button" className="admin-btn admin-btn--quiet admin-btn--icon" onClick={() => setEditing(undefined)} aria-label="Close">
              <X size={14} />
            </button>
          </div>
          <div className="admin-form-grid">
            <label className="admin-field">
              <span>Kind</span>
              <select className="admin-select" value={draft.kind} onChange={(e) => setDraft((d) => ({ ...d, kind: e.target.value }))}>
                <option value="promo">Promotion</option>
                <option value="ad">Ad</option>
              </select>
            </label>
            <label className="admin-field">
              <span>Placement</span>
              <select className="admin-select" value={draft.placement} onChange={(e) => setDraft((d) => ({ ...d, placement: e.target.value }))}>
                <option value="home">Home</option>
                <option value="browse">Browse</option>
                <option value="resources">Resources</option>
                <option value="my-learning">My learning</option>
              </select>
            </label>
            <label className="admin-field admin-field--wide">
              <span>Title</span>
              <input value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} />
            </label>
            <label className="admin-field admin-field--wide">
              <span>Body</span>
              <textarea rows={3} value={draft.body} onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))} />
            </label>
            <label className="admin-field">
              <span>Image URL</span>
              <input value={draft.imageUrl} onChange={(e) => setDraft((d) => ({ ...d, imageUrl: e.target.value }))} placeholder="https://…" />
            </label>
            <label className="admin-field">
              <span>Link URL</span>
              <input value={draft.linkUrl} onChange={(e) => setDraft((d) => ({ ...d, linkUrl: e.target.value }))} placeholder="/premium or https://…" />
            </label>
            <label className="admin-field">
              <span>Button label</span>
              <input value={draft.ctaLabel} onChange={(e) => setDraft((d) => ({ ...d, ctaLabel: e.target.value }))} placeholder="See Premium" />
            </label>
            <label className="admin-field">
              <span>Show again after (hours, 0 = every visit)</span>
              <input
                type="number"
                min={0}
                className="admin-input"
                value={draft.frequencyHours}
                onChange={(e) => setDraft((d) => ({ ...d, frequencyHours: Number(e.target.value) || 0 }))}
              />
            </label>
            <label className="admin-field">
              <span>Starts</span>
              <input type="datetime-local" className="admin-input" value={draft.startsAt} onChange={(e) => setDraft((d) => ({ ...d, startsAt: e.target.value }))} />
            </label>
            <label className="admin-field">
              <span>Ends</span>
              <input type="datetime-local" className="admin-input" value={draft.endsAt} onChange={(e) => setDraft((d) => ({ ...d, endsAt: e.target.value }))} />
            </label>
            <label className="admin-field" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={draft.active} onChange={(e) => setDraft((d) => ({ ...d, active: e.target.checked }))} />
              <span>Active</span>
            </label>
          </div>
          <div className="admin-form-actions admin-form-actions--sticky">
            <button type="button" className="admin-btn" onClick={() => setEditing(undefined)} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="admin-btn admin-btn--primary" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Create banner"}
            </button>
          </div>
        </div>
      )}

      {rows === null ? (
        <div className="admin-skeleton" style={{ height: 180, display: "block" }} />
      ) : rows.length === 0 ? (
        <AdminEmpty
          icon={<Megaphone size={18} />}
          title="No promotions yet"
          hint="A banner appears on the chosen page until its end date or the reader dismisses it."
          action={{ label: "New banner", onClick: () => open(null) }}
        />
      ) : (
        <div className="admin-card admin-card--flush" style={{ overflowX: "auto" }}>
          <table className="admin-table">
            <thead>
              <tr>
                <th>Banner</th>
                <th>Placement</th>
                <th>Status</th>
                <th>Views</th>
                <th>Clicks</th>
                <th>Created</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((promo) => (
                <tr key={promo.id}>
                  <td>
                    <strong>{promo.title}</strong>
                    <div className="admin-table__quiet">
                      {promo.kind === "ad" ? "Ad" : "Promotion"}
                      {promo.linkUrl ? ` · ${promo.linkUrl}` : ""}
                    </div>
                  </td>
                  <td>{promo.placement}</td>
                  <td>{promo.active ? "Live" : "Paused"}</td>
                  <td className="admin-table__num">{promo.views}</td>
                  <td className="admin-table__num">{promo.clicks}</td>
                  <td>{formatDate(promo.createdAt)}</td>
                  <td className="admin-table__actions">
                    <button type="button" className="admin-btn admin-btn--quiet admin-btn--sm" onClick={() => open(promo)}>
                      Edit
                    </button>{" "}
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost admin-btn--sm"
                      onClick={() => void toggle(promo)}
                      disabled={busy === promo.id}
                    >
                      {promo.active ? "Pause" : "Resume"}
                    </button>{" "}
                    <ConfirmButton
                      onConfirm={() => remove(promo)}
                      busy={busy === promo.id}
                      label=""
                      ariaLabel={`Delete ${promo.title}`}
                      question="Delete this banner?"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
