"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Info, LifeBuoy, Save } from "lucide-react";
import { get, patch } from "@/lib/api";
import { useAdminToast } from "@/components/admin/AdminToast";

interface SupportSettings {
  id: string;
  email: string;
  telegram: string | null;
  groupUrl: string | null;
  phone: string | null;
  whatsapp: string | null;
  hours: string | null;
  note: string | null;
  updatedAt: string;
}

interface SupportForm {
  email: string;
  telegram: string;
  groupUrl: string;
  phone: string;
  whatsapp: string;
  hours: string;
  note: string;
}

const EMPTY: SupportForm = {
  email: "",
  telegram: "",
  groupUrl: "",
  phone: "",
  whatsapp: "",
  hours: "",
  note: "",
};

/**
 * Site-wide configuration.
 *
 * The support card is a real database row: every field here is what the web
 * page, the bot's /support card and the Premium page read. Editing it needs no
 * deployment. Payments are still environment-driven, so they stay read-only.
 */
const PLANS = [
  { name: "1 Month", days: 30, price: "$1.99", badge: null },
  { name: "3 Months", days: 90, price: "$3.99", badge: null },
  { name: "6 Months", days: 182, price: "$5.99", badge: "Best value" },
];

function Value({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="admin-field">
      <span className="admin-label">{label}</span>
      <div className="admin-readonly" tabIndex={0} aria-label={label}>
        {value}
      </div>
      {hint && <span className="admin-field__hint">{hint}</span>}
    </div>
  );
}

export default function AdminSettings() {
  const toast = useAdminToast();
  const [form, setForm] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    get<SupportSettings>("/admin/support/settings")
      .then((s) =>
        setForm({
          email: s.email ?? "",
          telegram: s.telegram ?? "",
          groupUrl: s.groupUrl ?? "",
          phone: s.phone ?? "",
          whatsapp: s.whatsapp ?? "",
          hours: s.hours ?? "",
          note: s.note ?? "",
        }),
      )
      .catch((e) => toast.error(e instanceof Error ? e.message : "Could not load settings"))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key: keyof SupportForm, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (!form.email.trim()) return toast.error("A support email is required");
    setSaving(true);
    try {
      await patch("/admin/support/settings", {
        email: form.email.trim(),
        telegram: form.telegram.trim(),
        groupUrl: form.groupUrl.trim(),
        phone: form.phone.trim(),
        whatsapp: form.whatsapp.trim(),
        hours: form.hours.trim(),
        note: form.note.trim(),
      });
      toast.success("Support contact updated everywhere");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-desc">
            The support contact card users see on the web and in the bot. Changes are live
            immediately — no deployment.
          </p>
        </div>
        <Link href="/admin/support" className="admin-btn admin-btn--ghost">
          <LifeBuoy size={14} /> Open the support inbox
        </Link>
      </div>

      <div className="admin-notice" style={{ marginBottom: 14 }}>
        <Info size={14} />
        <span>
          <strong>One source of truth.</strong> These fields feed <code>/support</code> in the bot,
          the web support page, the Premium page and the footer. Leave a channel blank to hide it.
        </span>
      </div>

      <div className="admin-grid-2">
        <div className="admin-card">
          <h3>Support contact</h3>
          {loading ? (
            <p className="muted">Loading…</p>
          ) : (
            <div className="admin-form-grid" style={{ gridTemplateColumns: "minmax(0, 1fr)", marginBottom: 0 }}>
              <label className="admin-field">
                <span className="admin-label">Support email *</span>
                <input
                  className="admin-input"
                  type="email"
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                  placeholder="syncourse7@gmail.com"
                />
              </label>
              <label className="admin-field">
                <span className="admin-label">Telegram channel</span>
                <input
                  className="admin-input"
                  value={form.telegram}
                  onChange={(e) => set("telegram", e.target.value)}
                  placeholder="https://t.me/syncourse1"
                />
              </label>
              <label className="admin-field">
                <span className="admin-label">Community group</span>
                <input
                  className="admin-input"
                  value={form.groupUrl}
                  onChange={(e) => set("groupUrl", e.target.value)}
                  placeholder="https://t.me/syncourse_chat"
                />
              </label>
              <label className="admin-field">
                <span className="admin-label">Phone</span>
                <input
                  className="admin-input"
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                  placeholder="+251 …"
                />
              </label>
              <label className="admin-field">
                <span className="admin-label">WhatsApp</span>
                <input
                  className="admin-input"
                  value={form.whatsapp}
                  onChange={(e) => set("whatsapp", e.target.value)}
                  placeholder="+251 …"
                />
              </label>
              <label className="admin-field">
                <span className="admin-label">Reply-time note</span>
                <input
                  className="admin-input"
                  value={form.hours}
                  onChange={(e) => set("hours", e.target.value)}
                  placeholder="We usually reply within one business day."
                />
              </label>
              <label className="admin-field">
                <span className="admin-label">Extra note</span>
                <textarea
                  className="admin-input"
                  rows={3}
                  value={form.note}
                  onChange={(e) => set("note", e.target.value)}
                  placeholder="Anything else users should know before writing."
                />
              </label>
              <div className="admin-form-actions admin-form-actions--sticky">
                <button
                  type="button"
                  className="admin-btn admin-btn--primary"
                  onClick={save}
                  disabled={saving}
                >
                  <Save size={14} /> {saving ? "Saving…" : "Save support card"}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="admin-card">
          <h3>Payments</h3>
          <div className="admin-form-grid" style={{ gridTemplateColumns: "minmax(0, 1fr)", marginBottom: 0 }}>
            <Value label="Telebirr account shown to users" value="09 11 22 33 44" />
            <Value
              label="Crypto note"
              value="USDT, BTC, ETH and more — checkout on OxaPay's secure page"
              hint="Shown under the OxaPay checkout button."
            />
            <Value
              label="Telegram bot"
              value="@syncourse_bot"
              hint="Handles downloads, support replies and payment notifications."
            />
          </div>
          <p className="admin-field__hint" style={{ marginTop: 12 }}>
            Payment values are set in the API environment, so they are shown here but not editable.
          </p>
        </div>
      </div>

      <div className="admin-card admin-card--flush" style={{ marginTop: 14 }}>
        <div className="admin-card__head">
          <h3>Plans on the Premium page</h3>
          <span className="admin-section-head__hint">Priced in the API</span>
        </div>
        <table className="admin-table">
          <thead>
            <tr>
              <th>Plan</th>
              <th className="admin-table__num">Days</th>
              <th className="admin-table__num">Price</th>
              <th>Badge</th>
            </tr>
          </thead>
          <tbody>
            {PLANS.map((p) => (
              <tr key={p.name}>
                <td className="admin-cell-title" data-role="head">
                  {p.name}
                </td>
                <td className="admin-table__num" data-label="Days">
                  {p.days}
                </td>
                <td className="admin-table__num" data-label="Price">
                  {p.price}
                </td>
                <td data-role="wide">{p.badge ? <span className="admin-badge admin-badge--violet">{p.badge}</span> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
