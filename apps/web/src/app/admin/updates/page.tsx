"use client";

import { useEffect, useState } from "react";
import { Megaphone, Plus, X } from "lucide-react";
import { del, get, patch, post } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { ReleaseNote } from "@/lib/types";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import ConfirmButton from "@/components/admin/ConfirmButton";

interface Draft {
  version: string;
  title: string;
  body: string;
  published: boolean;
}

const EMPTY: Draft = { version: "", title: "", body: "", published: true };

/**
 * Release notes are the public "What's new" feed. Writing one here publishes it
 * on /updates immediately; the bell's footer links there, so a reader who sees
 * a notification can find the full story.
 */
export default function AdminUpdatesPage() {
  const toast = useAdminToast();
  const [rows, setRows] = useState<ReleaseNote[] | null>(null);
  const [editing, setEditing] = useState<ReleaseNote | null | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    get<ReleaseNote[]>("/admin/updates")
      .then(setRows)
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : "Could not load release notes");
        setRows([]);
      });

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (note: ReleaseNote | null) => {
    setEditing(note);
    setDraft(
      note
        ? { version: note.version, title: note.title, body: note.body, published: note.published }
        : EMPTY,
    );
  };

  const save = async () => {
    if (!draft.version.trim() || !draft.title.trim() || !draft.body.trim()) {
      toast.error("Version, title and body are required");
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const saved = await patch<ReleaseNote>(`/admin/updates/${editing.id}`, draft);
        setRows((p) => (p ? p.map((r) => (r.id === saved.id ? saved : r)) : [saved]));
        toast.success(`v${saved.version} updated`);
      } else {
        const saved = await post<ReleaseNote>("/admin/updates", draft);
        setRows((p) => [saved, ...(p ?? [])]);
        toast.success(`v${saved.version} published`);
      }
      setEditing(undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save that note");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (note: ReleaseNote) => {
    setBusy(note.id);
    try {
      await del(`/admin/updates/${note.id}`);
      setRows((p) => (p ? p.filter((r) => r.id !== note.id) : []));
      toast.success(`v${note.version} deleted`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete that note");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Release notes</h1>
          <p className="page-desc">
            Published at <a href="/updates">/updates</a>. Markdown is supported — headings, lists,
            links and code.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button type="button" className="admin-btn admin-btn--primary" onClick={() => open(null)}>
            <Plus size={13} /> New note
          </button>
        </div>
      </div>

      {editing !== undefined && (
        <div className="admin-panel">
          <div className="admin-panel__head">
            <span className="admin-panel__title">{editing ? `Edit v${editing.version}` : "New release note"}</span>
            <button type="button" className="admin-btn admin-btn--quiet admin-btn--icon" onClick={() => setEditing(undefined)} aria-label="Close">
              <X size={14} />
            </button>
          </div>
          <div className="admin-form-grid">
            <label className="admin-field">
              <span>Version</span>
              <input
                value={draft.version}
                onChange={(e) => setDraft((d) => ({ ...d, version: e.target.value }))}
                placeholder="1.2.0"
              />
            </label>
            <label className="admin-field">
              <span>Title</span>
              <input
                value={draft.title}
                onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                placeholder="What changed"
              />
            </label>
            <label className="admin-field admin-field--wide">
              <span>Body (markdown)</span>
              <textarea
                rows={10}
                value={draft.body}
                onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                placeholder={"## Added\n- Something useful\n\n## Fixed\n- A bug"}
              />
            </label>
            <label className="admin-field" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={draft.published}
                onChange={(e) => setDraft((d) => ({ ...d, published: e.target.checked }))}
              />
              <span>Published (visible on /updates)</span>
            </label>
          </div>
          <div className="admin-form-actions admin-form-actions--sticky">
            <button type="button" className="admin-btn" onClick={() => setEditing(undefined)} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="admin-btn admin-btn--primary" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Publish"}
            </button>
          </div>
        </div>
      )}

      {rows === null ? (
        <div className="admin-skeleton" style={{ height: 180, display: "block" }} />
      ) : rows.length === 0 ? (
        <AdminEmpty
          icon={<Megaphone size={18} />}
          title="No release notes yet"
          hint="Publish the first one and it appears on /updates and in the app."
          action={{ label: "New note", onClick: () => open(null) }}
        />
      ) : (
        <div className="admin-card admin-card--flush" style={{ overflowX: "auto" }}>
          <table className="admin-table">
            <thead>
              <tr>
                <th>Version</th>
                <th>Title</th>
                <th>Published</th>
                <th>Date</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((note) => (
                <tr key={note.id}>
                  <td className="mono">v{note.version}</td>
                  <td>{note.title}</td>
                  <td>{note.published ? "Live" : "Draft"}</td>
                  <td>{formatDate(note.publishedAt)}</td>
                  <td className="admin-table__actions">
                    <button type="button" className="admin-btn admin-btn--quiet" onClick={() => open(note)}>
                      Edit
                    </button>{" "}
                    <ConfirmButton
                      onConfirm={() => remove(note)}
                      busy={busy === note.id}
                      label=""
                      ariaLabel={`Delete v${note.version}`}
                      question="Delete this note?"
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
