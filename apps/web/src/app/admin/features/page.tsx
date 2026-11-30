"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, Rocket } from "lucide-react";
import { get, patch } from "@/lib/api";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";

type FeatureStage = "admin" | "public" | "off";

interface AdminFeature {
  key: string;
  label: string;
  description: string;
  stage: FeatureStage;
  categorySlug: string | null;
  deepLink: string | null;
  releasedAt: string | null;
  announceOnRelease: boolean;
  sortOrder: number;
  lastRelease: { id: string; title: string; releasedAt: string } | null;
}

const STAGES: { value: FeatureStage; label: string; hint: string }[] = [
  { value: "admin", label: "Admin preview", hint: "Staff only — nobody else can see or fetch it." },
  { value: "public", label: "Public", hint: "Released to everyone; a one-time notice is sent." },
  { value: "off", label: "Off", hint: "Hidden from everyone, including staff." },
];

/**
 * Server-authoritative feature releases.
 *
 * Every client asks the API what it may show, and every gated endpoint re-checks
 * the same answer. Flipping a row here changes what the web app, the mobile app
 * and any future client can reach on their next request — no deploy required.
 * Pulling a broken surface back to "Admin preview" is immediate and silent.
 */
export default function AdminFeaturesPage() {
  const toast = useAdminToast();
  const [rows, setRows] = useState<AdminFeature[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    get<AdminFeature[]>("/admin/features")
      .then(setRows)
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : "Could not load features");
        setRows([]);
      });

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setStage = async (row: AdminFeature, stage: FeatureStage) => {
    if (row.stage === stage) return;
    setBusy(row.key);
    try {
      await patch(`/admin/features/${row.key}`, { stage });
      setRows((p) =>
        p ? p.map((f) => (f.key === row.key ? { ...f, stage } : f)) : p,
      );
      toast.success(
        stage === "public"
          ? `${row.label} released to everyone`
          : stage === "admin"
            ? `${row.label} is back to admin preview`
            : `${row.label} is off for everyone`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change that feature");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Feature releases</h1>
          <p className="page-desc">
            Unfinished surfaces stay in <strong>Admin preview</strong> until you release them. The
            API enforces this for every client, so hiding a nav link is not the only protection —
            a hand-crafted request still gets a 404.
          </p>
        </div>
      </div>

      {rows === null ? (
        <div className="admin-skeleton" style={{ height: 180, display: "block" }} />
      ) : rows.length === 0 ? (
        <AdminEmpty
          icon={<Rocket size={18} />}
          title="No features registered"
          hint="A feature appears here the first time the API boots with its registry entry."
        />
      ) : (
        <div className="admin-card admin-card--flush" style={{ overflowX: "auto" }}>
          <table className="admin-table">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Stage</th>
                <th>Last release</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td>
                    <strong>{row.label}</strong>
                    <div className="mono" style={{ fontSize: 11, opacity: 0.65 }}>
                      {row.key}
                      {row.categorySlug ? ` · ${row.categorySlug}` : ""}
                    </div>
                    {row.description && (
                      <div className="muted" style={{ fontSize: 12, maxWidth: 460 }}>
                        {row.description}
                      </div>
                    )}
                  </td>
                  <td>
                    <span
                      className="admin-badge"
                      title={STAGES.find((s) => s.value === row.stage)?.hint}
                    >
                      {row.stage === "public" ? (
                        <Eye size={12} />
                      ) : (
                        <EyeOff size={12} />
                      )}{" "}
                      {STAGES.find((s) => s.value === row.stage)?.label ?? row.stage}
                    </span>
                  </td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {row.lastRelease ? row.lastRelease.title : "—"}
                  </td>
                  <td className="admin-table__actions">
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      {STAGES.map((stage) => (
                        <button
                          key={stage.value}
                          type="button"
                          className={`admin-btn ${
                            row.stage === stage.value ? "admin-btn--primary" : "admin-btn--quiet"
                          }`}
                          disabled={busy === row.key || row.stage === stage.value}
                          onClick={() => void setStage(row, stage.value)}
                          title={stage.hint}
                        >
                          {stage.label}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>
        Going public creates a release notice and one bell notification per reader. Returning to
        Admin preview or Off is silent and takes effect on the next request.
      </p>
    </div>
  );
}
