"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { FolderTree, Plus, Search, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { del, get, post, patch } from "@/lib/api";
import type { AdminCategoryRow } from "@/lib/types";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import ConfirmButton from "@/components/admin/ConfirmButton";
import { plural } from "@/lib/format";

/**
 * The icon is a category's whole visual identity in browse, so it gets a grid
 * rather than a text box you have to paste into. Grouped by the subjects a
 * course catalogue actually has, so the right one is findable by scanning.
 */
const CATEGORY_ICONS = [
  // General learning
  "📚", "📖", "🎓", "🏫", "📝", "✏️", "🧠", "💡", "🎯", "🗂️", "📜", "🧑‍🏫",
  // Software & data
  "💻", "🖥️", "⌨️", "🧑‍💻", "🌐", "📱", "🤖", "🧩", "🗄️", "💾", "⚙️", "🛠️",
  "🐍", "☕", "🔗", "🧪", "🚀", "🕹️", "👾", "📡", "🔌", "🧵",
  // Security & networking
  "🔐", "🔑", "🛡️", "🚨", "🕵️", "🧯",
  // Science & engineering
  "🔬", "🧬", "⚗️", "🔭", "🧮", "📐", "📏", "⚛️", "🌡️", "🏗️", "🔧", "🛰️",
  // Business, money & data viz
  "📊", "📈", "📉", "💹", "💰", "💳", "🏦", "💼", "📋", "🤝", "🏷️", "📦",
  // Design & media
  "🎨", "🖌️", "🖼️", "📷", "🎥", "🎬", "🎧", "🎵", "🎹", "🎤", "✒️", "🪄",
  // Health, life & language
  "🩺", "💊", "🧘", "🏋️", "⚽", "🍳", "🌱", "🐾", "❤️", "🗣️", "🌍", "🧭",
  // Time & status
  "⏱️", "📅", "✅", "⭐", "🔥", "✨",
];

export default function AdminCategoriesPage() {
  return (
    <Suspense fallback={<div className="admin-skeleton" style={{ height: 180, display: "block" }} />}>
      <AdminCategories />
    </Suspense>
  );
}

function AdminCategories() {
  const toast = useAdminToast();
  const wantsNew = useSearchParams().get("new") === "1";
  const [rows, setRows] = useState<AdminCategoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<AdminCategoryRow | null | undefined>(undefined);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("📚");
  const [visible, setVisible] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    get<AdminCategoryRow[]>("/admin/categories")
      .then(setRows)
      .catch((e) => toast.error(e.message))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (wantsNew) open(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsNew]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((c) => c.name.toLowerCase().includes(q));
  }, [rows, query]);

  // Empty categories are the ones worth spotting: they show up in browse with
  // nothing behind them.
  const empty = rows.filter((c) => c.courseCount === 0).length;
  const hidden = rows.filter((c) => !c.visible).length;

  function open(c: AdminCategoryRow | null) {
    setEditing(c);
    setName(c?.name ?? "");
    setIcon(c?.icon ?? "📚");
    setVisible(c?.visible ?? true);
  }
  const close = () => setEditing(undefined);

  const save = async () => {
    if (!name.trim()) return toast.error("A name is required");
    setSaving(true);
    try {
      if (editing) {
        const res = await patch<{ id: string; name: string; visible: boolean }>(
          `/admin/categories/${editing.id}`,
          { name, icon, visible },
        );
        setRows((p) => p.map((x) => (x.id === res.id ? { ...x, name: res.name, icon, visible: res.visible } : x)));
        toast.success(`${res.name} updated`);
      } else {
        const res = await post<{ id: string; name: string; slug: string }>("/admin/categories", { name, icon, visible });
        setRows((p) => [
          ...p,
          {
            id: res.id,
            name: res.name,
            slug: res.slug,
            icon,
            coverImage: null,
            sortOrder: p.length,
            visible,
            courseCount: 0,
            createdAt: new Date().toISOString(),
          },
        ]);
        toast.success(`${res.name} added`);
      }
      close();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save that category");
    } finally {
      setSaving(false);
    }
  };

  /**
   * Releasing a shelf is a one-tap decision, not a form edit: staff flip it
   * the moment the first course on that shelf is published.
   */
  const toggleVisible = async (c: AdminCategoryRow) => {
    setBusyId(c.id);
    try {
      const res = await patch<{ id: string; name: string; visible: boolean }>(
        `/admin/categories/${c.id}`,
        { visible: !c.visible },
      );
      setRows((p) => p.map((x) => (x.id === res.id ? { ...x, visible: res.visible } : x)));
      toast.success(res.visible ? `${c.name} is live for readers` : `${c.name} is hidden from readers`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change visibility");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (c: AdminCategoryRow) => {
    setBusyId(c.id);
    try {
      await del(`/admin/categories/${c.id}`);
      setRows((p) => p.filter((x) => x.id !== c.id));
      toast.success(`${c.name} deleted`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete that category");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Categories</h1>
          <p className="page-desc">
            Browse groupings shown on the home page — {rows.length.toLocaleString("en-US")} in use
            {empty > 0 && `, ${empty} with no courses`}
            {hidden > 0 && `, ${hidden} hidden from readers`}.
          </p>
        </div>
        <div className="admin-page-head__actions">
          <button type="button" className="admin-btn admin-btn--primary" onClick={() => open(null)}>
            <Plus size={13} /> New category
          </button>
        </div>
      </div>

      {editing !== undefined && (
        <div className="admin-panel">
          <div className="admin-panel__head">
            <span className="admin-panel__title">{editing ? `Edit ${editing.name}` : "New category"}</span>
            <button type="button" className="admin-btn admin-btn--quiet admin-btn--icon" onClick={close} aria-label="Close">
              <X size={14} />
            </button>
          </div>
          <div className="admin-form-grid">
            <label className="admin-field">
              <span className="admin-label">Name</span>
              <input className="admin-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </label>
            <div className="admin-field admin-field--wide">
              <span className="admin-label">Icon</span>
              <div className="admin-inline" style={{ gap: 9 }}>
                <span style={{ fontSize: 21, lineHeight: 1, width: 26, textAlign: "center" }} aria-hidden="true">
                  {icon}
                </span>
                <input
                  className="admin-input"
                  aria-label="Category icon"
                  value={icon}
                  onChange={(e) => setIcon(e.target.value)}
                  style={{ minWidth: 0, width: 72, fontSize: 16 }}
                />
                <span className="admin-field__hint">Pick one below, or paste any emoji.</span>
              </div>
              <div className="admin-iconpick" role="group" aria-label="Suggested category icons">
                {CATEGORY_ICONS.map((e) => (
                  <button key={e} type="button" aria-pressed={icon === e} aria-label={`Use ${e}`} onClick={() => setIcon(e)}>
                    {e}
                  </button>
                ))}
              </div>
            </div>
            <div className="admin-field admin-field--wide">
              <span className="admin-label">Visibility</span>
              <label className="admin-inline" style={{ gap: 7, fontSize: 12.5, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  className="admin-check"
                  checked={visible}
                  onChange={(e) => setVisible(e.target.checked)}
                />
                <span>
                  Show this shelf to readers
                  <span className="admin-dim">
                    {" "}
                    — leave off while the branch is still being filled; staff always see it
                  </span>
                </span>
              </label>
            </div>
          </div>
          <div className="admin-form-actions admin-form-actions--sticky">
            <button type="button" className="admin-btn admin-btn--primary" onClick={save} disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Create category"}
            </button>
            <button type="button" className="admin-btn admin-btn--ghost" onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="admin-toolbar">
        <span className="admin-search">
          <Search size={14} />
          <input
            className="admin-input"
            placeholder="Category name…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search categories"
          />
        </span>
        <span className="admin-toolbar__count">
          {filtered.length === rows.length ? `${rows.length} total` : `${filtered.length} of ${rows.length}`}
        </span>
      </div>

      <div className="admin-card admin-card--flush">
        {loading &&
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="admin-row">
              <span className="admin-skeleton" style={{ height: 26, flex: 1 }} />
            </div>
          ))}
        {!loading && filtered.length === 0 && (
          <AdminEmpty
            icon={<FolderTree size={18} />}
            title={rows.length === 0 ? "No categories yet" : "No category matches that search"}
            hint={
              rows.length === 0
                ? "Categories are how the site groups the catalogue — every course and resource picks one."
                : undefined
            }
            action={
              rows.length === 0
                ? { label: "New category", onClick: () => open(null) }
                : { label: "Clear search", onClick: () => setQuery("") }
            }
          />
        )}
        {filtered.map((c) => (
          <div key={c.id} className="admin-row">
            <span style={{ fontSize: 19, lineHeight: 1, width: 24, textAlign: "center" }} aria-hidden="true">
              {c.icon}
            </span>
            <div className="admin-row__main">
              <div className="admin-row__title">{c.name}</div>
              <div className="admin-row__meta">
                {c.courseCount === 0 ? "No courses yet" : plural(c.courseCount, "course")} ·{" "}
                {c.slug}
                {!c.visible && (
                  <>
                    {" · "}
                    <span className="admin-dim">Hidden from readers</span>
                  </>
                )}
              </div>
            </div>
            <div className="admin-row__actions">
              <button
                type="button"
                className="admin-btn admin-btn--ghost admin-btn--sm"
                onClick={() => toggleVisible(c)}
                disabled={busyId === c.id}
                title={c.visible ? "Remove this shelf from the public site" : "Release this shelf to readers"}
              >
                {c.visible ? "Hide" : "Show"}
              </button>
              <button type="button" className="admin-btn admin-btn--ghost admin-btn--sm" onClick={() => open(c)}>
                Edit
              </button>
              <ConfirmButton
                label="Delete"
                question={`Delete ${c.name}?`}
                confirmLabel="Yes, delete"
                busy={busyId === c.id}
                icon={false}
                className="admin-btn admin-btn--danger admin-btn--sm"
                onConfirm={() => remove(c)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
