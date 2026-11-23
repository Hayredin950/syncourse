"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, LifeBuoy, Send, XCircle } from "lucide-react";
import { get, patch, post } from "@/lib/api";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import { formatDate } from "@/lib/format";

interface TicketRow {
  id: string;
  subject: string | null;
  status: string;
  priority: string;
  createdAt: string;
  lastMessageAt: string;
  telegramId: string | null;
  telegramUsername: string | null;
  name: string | null;
  contactEmail: string | null;
  user: { id: string; name: string; username: string; email: string; planType: string } | null;
  messageCount: number;
  lastMessage: { direction: string; body: string; createdAt: string } | null;
}

interface TicketMessage {
  id: string;
  direction: "user" | "admin" | string;
  body: string;
  authorName: string | null;
  createdAt: string;
}

interface TicketDetail extends Omit<TicketRow, "messageCount" | "lastMessage"> {
  messages: TicketMessage[];
}

const STATUS_FILTERS = [
  { id: "", label: "All" },
  { id: "open", label: "Open" },
  { id: "answered", label: "Answered" },
  { id: "closed", label: "Closed" },
];

export default function AdminSupportPage() {
  const toast = useAdminToast();
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(
    (status: string) => {
      setLoading(true);
      get<TicketRow[]>(`/admin/support/tickets${status ? `?status=${status}` : ""}`)
        .then(setRows)
        .catch((e) => toast.error(e instanceof Error ? e.message : "Could not load tickets"))
        .finally(() => setLoading(false));
    },
    [toast],
  );

  useEffect(() => {
    load(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const open = async (id: string) => {
    setSelected(id);
    setReply("");
    try {
      setTicket(await get<TicketDetail>(`/admin/support/tickets/${id}`));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not open the ticket");
    }
  };

  const send = async () => {
    if (!ticket || !reply.trim()) return;
    setSending(true);
    try {
      const res = await post<{ delivered: boolean }>(`/admin/support/tickets/${ticket.id}/reply`, {
        message: reply.trim(),
      });
      toast.success(res.delivered ? "Reply delivered on Telegram" : "Reply saved (no Telegram recipient)");
      setReply("");
      await open(ticket.id);
      load(filter);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the reply");
    } finally {
      setSending(false);
    }
  };

  const setStatus = async (status: "open" | "answered" | "closed") => {
    if (!ticket) return;
    try {
      await patch(`/admin/support/tickets/${ticket.id}`, { status });
      toast.success(status === "closed" ? "Ticket closed" : "Ticket re-opened");
      await open(ticket.id);
      load(filter);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update the ticket");
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Support</h1>
          <p className="page-desc">
            Questions raised from the bot and the web. Answering here also delivers the reply to the
            person&rsquo;s Telegram when they are connected.
          </p>
        </div>
        <div className="admin-seg" role="tablist" aria-label="Ticket status">
          {STATUS_FILTERS.map((s) => (
            <button
              key={s.id || "all"}
              type="button"
              role="tab"
              aria-pressed={filter === s.id}
              onClick={() => setFilter(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="admin-grid-2">
        <div className="admin-card admin-card--flush">
          <div className="admin-card__head">
            <h3>
              <LifeBuoy size={15} /> {loading ? "Loading…" : `${rows.length} ticket${rows.length === 1 ? "" : "s"}`}
            </h3>
          </div>
          {!loading && rows.length === 0 ? (
            <AdminEmpty
              icon={<LifeBuoy size={18} />}
              title="No tickets here"
              hint="A question sent with /support in the bot or from the web support page lands here."
            />
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="admin-table">
                <tbody>
                  {rows.map((t) => {
                    const who = t.name ?? t.telegramUsername ?? t.contactEmail ?? t.user?.email ?? "Unknown";
                    return (
                      <tr
                        key={t.id}
                        data-selected={selected === t.id}
                        onClick={() => open(t.id)}
                        style={{ cursor: "pointer" }}
                      >
                        <td data-role="head">
                          <div className="admin-cell-title">{t.subject ?? "Support request"}</div>
                          <div className="muted" style={{ fontSize: 12 }}>
                            {who} · {t.messageCount} message{t.messageCount === 1 ? "" : "s"} ·{" "}
                            {formatDate(t.lastMessageAt)}
                          </div>
                        </td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <StatusBadge status={t.status} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="admin-card">
          {!ticket ? (
            <div className="muted" style={{ padding: 18, fontSize: 13 }}>
              Pick a ticket to read the conversation.
            </div>
          ) : (
            <>
              <div className="admin-card__head">
                <h3>{ticket.subject ?? "Support request"}</h3>
                <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <StatusBadge status={ticket.status} />
                  {ticket.status === "closed" ? (
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost"
                      onClick={() => setStatus("open")}
                    >
                      Re-open
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="admin-btn admin-btn--ghost"
                      onClick={() => setStatus("closed")}
                    >
                      <XCircle size={13} /> Close
                    </button>
                  )}
                </span>
              </div>

              <div style={{ padding: "0 16px 12px" }}>
                <p className="muted" style={{ fontSize: 12, margin: "0 0 10px" }}>
                  {ticket.telegramId
                    ? `Telegram ${ticket.telegramUsername ? `@${ticket.telegramUsername} · ` : ""}id ${ticket.telegramId}`
                    : "No Telegram account — answer by email or in this thread"}
                  {ticket.contactEmail ? ` · ${ticket.contactEmail}` : ""}
                </p>

                <div style={{ display: "grid", gap: 10, marginBottom: 14 }}>
                  {ticket.messages.map((m) => (
                    <div
                      key={m.id}
                      style={{
                        borderRadius: 10,
                        padding: "10px 12px",
                        background:
                          m.direction === "admin"
                            ? "var(--adm-accent-soft)"
                            : "rgba(255,255,255,0.035)",
                        border: "1px solid var(--adm-line)",
                      }}
                    >
                      <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                        {m.direction === "admin" ? `Team${m.authorName ? ` · ${m.authorName}` : ""}` : m.authorName ?? "User"}
                        {" · "}
                        {formatDate(m.createdAt)}
                      </div>
                      <div style={{ fontSize: 13, whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{m.body}</div>
                    </div>
                  ))}
                </div>

                {ticket.status !== "closed" && (
                  <>
                    <label className="admin-field">
                      <span className="admin-label">Your reply</span>
                      <textarea
                        className="admin-input"
                        rows={5}
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                        placeholder="Write the answer the user will receive…"
                      />
                    </label>
                    <button
                      type="button"
                      className="admin-btn admin-btn--primary"
                      onClick={send}
                      disabled={sending || !reply.trim()}
                    >
                      <Send size={13} /> {sending ? "Sending…" : "Send reply"}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === "closed") {
    return (
      <span className="admin-badge admin-badge--gray">
        <XCircle size={11} /> Closed
      </span>
    );
  }
  if (status === "answered") {
    return (
      <span className="admin-badge admin-badge--green">
        <CheckCircle2 size={11} /> Answered
      </span>
    );
  }
  return (
    <span className="admin-badge admin-badge--warn">
      <Clock size={11} /> Open
    </span>
  );
}
