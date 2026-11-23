"use client";

import { useCallback, useEffect, useState } from "react";
import { History, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { get } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";

/**
 * Admin audit trail.
 *
 * The Activity log page composes a feed of what *users* did from four list
 * endpoints. This page is different: it reads `AdminAuditLog`, which the API
 * writes for every mutating console request, so it can answer "who deleted that
 * course, and what did they send?" after the fact.
 */
interface AuditRow {
  id: string;
  userId: string | null;
  actor: string | null;
  method: string;
  path: string;
  status: number;
  ip: string | null;
  summary: string | null;
  result: string | null;
  createdAt: string;
}

const METHOD_TONE: Record<string, string> = {
  POST: "#1d6f42",
  PATCH: "#8a6d1d",
  PUT: "#8a6d1d",
  DELETE: "#a12626",
};

function pretty(value: string | null, max = 360): string {
  if (!value) return "—";
  try {
    const parsed = JSON.parse(value);
    const text = JSON.stringify(parsed, null, 2);
    return text.length > max ? `${text.slice(0, max)}…` : text;
  } catch {
    return value.length > max ? `${value.slice(0, max)}…` : value;
  }
}

export default function AdminAudit() {
  const toast = useAdminToast();
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(
    (q = "") => {
      setLoading(true);
      const suffix = q.trim() ? `?take=200&q=${encodeURIComponent(q.trim())}` : "?take=120";
      get<AuditRow[]>(`/admin/audit${suffix}`)
        .then(setRows)
        .catch((e) => {
          toast.error(e instanceof Error ? e.message : "Could not load the audit trail");
          setRows([]);
        })
        .finally(() => setLoading(false));
    },
    [toast],
  );

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Admin audit</h1>
          <p className="page-desc">
            Every create, edit and delete made in this console, with the account that sent it and
            the redacted payload. Passwords, tokens and gift codes are never stored. Writes also
            require a sign-in from the last 12 hours.
          </p>
        </div>
        <button className="admin-btn admin-btn--ghost" onClick={() => load(query)} disabled={loading}>
          <RefreshCw size={13} /> {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <form
        className="admin-card"
        style={{ marginBottom: 16, display: "flex", gap: 10, alignItems: "center" }}
        onSubmit={(e) => {
          e.preventDefault();
          load(query);
        }}
      >
        <Search size={15} className="muted" />
        <input
          className="admin-input"
          style={{ flex: 1, minWidth: 0 }}
          placeholder="Filter by account or route — e.g. hayre, /admin/courses, DELETE"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="admin-btn" type="submit" disabled={loading}>
          Search
        </button>
      </form>

      {rows === null ? (
        <div className="admin-skeleton" style={{ height: 160 }} />
      ) : rows.length === 0 ? (
        <AdminEmpty
          icon={<ShieldCheck size={28} />}
          title="No admin changes recorded yet"
          hint="The first edit, import or delete you make will appear here with its account and time."
        />
      ) : (
        <table className="admin-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Account</th>
              <th>Request</th>
              <th>Status</th>
              <th>Sent</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const expanded = open === row.id;
              return (
                <tr key={row.id} style={{ verticalAlign: "top" }}>
                  <td style={{ whiteSpace: "nowrap" }}>{formatDate(row.createdAt)}</td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{row.actor || "—"}</div>
                    {row.ip && (
                      <div className="muted mono" style={{ fontSize: 10.5 }}>
                        {row.ip}
                      </div>
                    )}
                  </td>
                  <td>
                    <span
                      className="mono"
                      style={{
                        fontWeight: 800,
                        color: METHOD_TONE[row.method] ?? "inherit",
                        marginRight: 6,
                      }}
                    >
                      {row.method}
                    </span>
                    <span className="mono" style={{ fontSize: 11.5 }}>
                      {row.path}
                    </span>
                  </td>
                  <td>
                    <span className={`admin-badge ${row.status >= 400 ? "admin-badge--red" : "admin-badge--green"}`}>
                      {row.status}
                    </span>
                  </td>
                  <td style={{ maxWidth: 260 }}>
                    <pre
                      className="mono"
                      style={{ margin: 0, fontSize: 10.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}
                    >
                      {expanded ? pretty(row.summary, 1600) : pretty(row.summary, 120)}
                    </pre>
                    {row.summary && row.summary.length > 80 && (
                      <button
                        className="admin-btn admin-btn--ghost admin-btn--sm"
                        onClick={() => setOpen(expanded ? null : row.id)}
                      >
                        <History size={11} /> {expanded ? "Collapse" : "Expand"}
                      </button>
                    )}
                  </td>
                  <td style={{ maxWidth: 220 }}>
                    <pre
                      className="mono"
                      style={{ margin: 0, fontSize: 10.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}
                    >
                      {pretty(row.result, expanded ? 900 : 90)}
                    </pre>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
