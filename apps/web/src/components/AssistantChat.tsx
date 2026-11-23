"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Maximize2, Minimize2, Sparkles, X } from "lucide-react";
import { ApiError, get, post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import pageStyles from "@/app/assistant/assistant.module.css";
import dockStyles from "./AssistantChat.module.css";

interface Status {
  enabled: boolean;
  mode: "llm" | "extractive";
  provider: string | null;
  model: string | null;
  dailyCap: { anonymous: number; member: number; premium?: number };
  viewer?: { premium: boolean; cap: number; used: number; remaining: number };
}

interface Citation {
  index: number;
  courseId: string;
  courseTitle: string;
  courseSlug: string;
  kind: string;
  name: string;
  moduleTitle: string | null;
  snippet: string;
  url: string;
}

interface Answer {
  answer: string;
  /** Product answers describe Syncourse itself; catalogue answers cite files. */
  scope?: "catalogue" | "product";
  mode: "llm" | "extractive";
  provider: string | null;
  notice: string | null;
  citations: Citation[];
  courses: Array<{
    id: string;
    title: string;
    slug: string;
    level: string;
    ratingAvg: number;
    isPremium: boolean;
    locked: boolean;
  }>;
  premiumActive: boolean;
}

type Turn =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; answer?: Answer; proposal?: Proposal; action?: ActionResult };

/** A write the assistant is asking permission to perform. */
interface Proposal {
  kind: string;
  summary: string;
  token: string | null;
  reply?: string;
}

interface ActionResult {
  ok: boolean;
  message: string;
  url?: string;
}

/** What the admin "Actions" mode accepts. Shown as examples, not a form. */
const ACTION_SUGGESTIONS = [
  'create course "Flutter Bootcamp" by Stephen Grider',
  "create resource Figma shortcuts | 40 keyboard shortcuts | cheat-sheet",
  "publish draft ab12cd34",
];

/** Sent back to the API as context; the server keeps the last eight. */
interface HistoryTurn {
  role: "user" | "assistant";
  content: string;
}

const SUGGESTIONS = [
  "Where should I start with AI agents?",
  "Which course teaches Flutter from scratch?",
  "How do I automate my business with n8n?",
  "What does the RAG course actually cover?",
];

const SCOPED_SUGGESTIONS = [
  "What does this course cover?",
  "What should I know before starting?",
  "Which lessons matter most?",
];

/** Follow-ups offered under an answer, so the thread keeps moving. */
const FOLLOW_UPS = ["Which one should I start with?", "What is the prerequisite?", "Show me the closest alternative"];

/** The kind label a reader understands, not the indexer's name for it. */
const KIND_LABEL: Record<string, string> = {
  subtitle: "transcript",
  pdf: "PDF notes",
  text: "notes",
  json: "workflow file",
  html: "page text",
  "entry-name": "file in the archive",
  lesson: "lesson",
};

const STORAGE_KEY = "syncourse.assistant.thread.v1";
const MAX_STORED_TURNS = 16;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS = 1_200;

interface StoredThread {
  courseSlug: string | null;
  turns: Turn[];
}

function readThread(): StoredThread | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredThread;
    if (!parsed || !Array.isArray(parsed.turns) || parsed.turns.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface AssistantChatProps {
  /** The page keeps its generous header and composer; the dock is compact. */
  variant?: "page" | "dock";
  /** Scope supplied by the page that opened the dock. `undefined` keeps the stored scope. */
  initialCourseSlug?: string | null;
  initialCourseTitle?: string | null;
  /** Ask this once the status endpoint answers. */
  initialQuestion?: string | null;
  /** Page only: mirror `?q=` and `?course=` in the address bar. */
  syncUrl?: boolean;
  /** Dock only. */
  onClose?: () => void;
  /** Dock only. */
  onToggleExpand?: () => void;
  expanded?: boolean;
}

/**
 * The assistant conversation itself, shared by `/assistant` and the floating
 * dock. Keeping one component means the dock cannot drift into a second, worse
 * assistant: the same thread storage, status checks, citations and error
 * handling run in both places.
 */
export default function AssistantChat({
  variant = "page",
  initialCourseSlug,
  initialCourseTitle,
  initialQuestion,
  syncUrl = false,
  onClose,
  onToggleExpand,
  expanded = false,
}: AssistantChatProps) {
  const { user } = useAuth();
  const canAct = Boolean(user?.isStaff);
  const [mode, setMode] = useState<"ask" | "do">("ask");
  const [status, setStatus] = useState<Status | null>(null);
  const [question, setQuestion] = useState("");
  const [courseSlug, setCourseSlug] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedQuestion, setFailedQuestion] = useState<string | null>(null);

  const inputId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const scrollBox = useRef<HTMLDivElement>(null);
  /** The question a link handed us (`?q=`), sent once the status is known. */
  const bootQuestion = useRef<string | null>(null);
  /** A ref, because the composer can ask twice before React re-renders. */
  const pendingRef = useRef(false);
  const turnsRef = useRef<Turn[]>([]);

  const commitTurns = useCallback((next: Turn[]) => {
    turnsRef.current = next;
    setTurns(next);
  }, []);

  // `?q=` lets the search page and the course page hand a question over, and
  // `?course=` scopes the answer to one course. Read them from the location
  // rather than `useSearchParams`, which would force a Suspense boundary on a
  // page that has nothing to stream. The dock receives the same facts as props.
  useEffect(() => {
    const fromUrl = syncUrl && typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const q = fromUrl?.get("q") ?? (initialQuestion ? initialQuestion : null);
    const course = fromUrl?.get("course") ?? initialCourseSlug ?? null;
    const stored = q ? null : readThread();

    if (course) setCourseSlug(course);
    else if (stored?.courseSlug) setCourseSlug(stored.courseSlug);

    if (q) bootQuestion.current = q.slice(0, 500);
    else if (stored) {
      // Asking about a different course should not leave answers about the last
      // one sitting under the new scope.
      if (variant === "dock" && initialCourseSlug && stored.courseSlug && stored.courseSlug !== initialCourseSlug) {
        commitTurns([]);
      } else {
        commitTurns(stored.turns);
      }
    }

    get<Status>("/assistant/status")
      .then(setStatus)
      .catch(() =>
        setStatus({
          enabled: false,
          mode: "extractive",
          provider: null,
          model: null,
          dailyCap: { anonymous: 0, member: 0 },
        }),
      );
  }, [commitTurns, initialCourseSlug, initialQuestion, syncUrl, variant]);

  useEffect(() => {
    if (turns.length === 0 && variant === "page") textarea.current?.focus();
  }, [turns.length, variant]);

  // A dock opening is a deliberate gesture, so put the cursor where the reader
  // is about to type. Phones get no autofocus: it would throw up the keyboard
  // before the panel has even settled.
  useEffect(() => {
    if (variant !== "dock" || initialQuestion) return;
    if (window.matchMedia?.("(pointer: fine)").matches) {
      textarea.current?.focus({ preventScroll: true });
    }
  }, [variant, initialQuestion]);

  // Persist the thread for the tab. A reload should not lose a good answer,
  // and the server holds no session of its own. The full page and the dock
  // share this key, so an answer started in one finishes in the other.
  useEffect(() => {
    try {
      if (turns.length === 0) {
        sessionStorage.removeItem(STORAGE_KEY);
        return;
      }
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ courseSlug, turns: turns.slice(-MAX_STORED_TURNS) } satisfies StoredThread),
      );
    } catch {
      // Private mode or a full quota: a lost transcript is not an error.
    }
  }, [turns, courseSlug]);

  const ask = useCallback(
    async (text: string) => {
      const clean = text.replace(/\s+/g, " ").trim();
      if (clean.length < 3 || pendingRef.current) return;

      pendingRef.current = true;
      setPending(true);
      setError(null);
      setFailedQuestion(null);
      setQuestion("");

      const history: HistoryTurn[] = turnsRef.current
        .slice(-MAX_HISTORY_TURNS)
        .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_HISTORY_CHARS) }));

      const userTurn: Turn = { role: "user", content: clean };
      commitTurns([...turnsRef.current, userTurn]);

      // Keep the latest question in the URL so a reload or a shared link
      // repeats it. The course scope stays until the reader clears it. The
      // dock only mirrors the page when it is opened from a shareable route.
      if (syncUrl) {
        const url = new URL(window.location.href);
        url.searchParams.set("q", clean);
        if (!courseSlug) url.searchParams.delete("course");
        window.history.replaceState(null, "", url);
      }

      try {
        const answer = await post<Answer>("/assistant/ask", {
          question: clean,
          ...(courseSlug ? { courseSlug } : {}),
          ...(history.length > 0 ? { history } : {}),
        });
        commitTurns([...turnsRef.current, { role: "assistant", content: answer.answer, answer }]);
      } catch (err) {
        setFailedQuestion(clean);
        setError(
          err instanceof ApiError
            ? err.message
            : "The assistant is unreachable right now. Try again in a moment.",
        );
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [commitTurns, courseSlug, syncUrl],
  );

  /**
   * Ask the write path for a proposal. Nothing is written here: the response is
   * a summary and a signed token, and only `confirmAction` spends it.
   */
  const propose = useCallback(
    async (text: string) => {
      const clean = text.replace(/\s+/g, " ").trim();
      if (clean.length < 3 || pendingRef.current) return;

      pendingRef.current = true;
      setPending(true);
      setError(null);
      setFailedQuestion(null);
      setQuestion("");
      commitTurns([...turnsRef.current, { role: "user", content: clean }]);

      try {
        const proposal = await post<Proposal>("/assistant/actions/propose", { instruction: clean });
        commitTurns([
          ...turnsRef.current,
          { role: "assistant", content: proposal.reply ?? proposal.summary, proposal },
        ]);
      } catch (err) {
        setFailedQuestion(clean);
        setError(
          err instanceof ApiError
            ? err.message
            : "Could not prepare that action. Check the syntax and try again.",
        );
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [commitTurns],
  );

  /** Execute exactly the proposal the operator confirmed. */
  const confirmAction = useCallback(
    async (turnIndex: number, token: string) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      try {
        const result = await post<ActionResult>("/assistant/actions/confirm", { token });
        const cleared = turnsRef.current.map((turn, i) =>
          i === turnIndex && turn.role === "assistant" ? { ...turn, proposal: undefined } : turn,
        );
        commitTurns([...cleared, { role: "assistant", content: result.message, action: result }]);
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : "That action did not complete. Nothing was changed.",
        );
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [commitTurns],
  );

  const cancelAction = useCallback(
    (turnIndex: number) => {
      commitTurns(turnsRef.current.filter((_, i) => i !== turnIndex));
    },
    [commitTurns],
  );

  const run = useCallback(
    (text: string) => (mode === "do" && canAct ? propose(text) : ask(text)),
    [ask, canAct, mode, propose],
  );

  // A link that arrives with a question asks it once. Waiting for `/status`
  // keeps a disabled assistant from showing an avoidable error.
  useEffect(() => {
    if (!status || !bootQuestion.current) return;
    const q = bootQuestion.current;
    bootQuestion.current = null;
    if (status.enabled) void ask(q);
    else setError("The assistant is switched off right now. The search page still works.");
  }, [status, ask]);

  useEffect(() => {
    if (turns.length === 0) return;
    if (variant === "dock") {
      const box = scrollBox.current;
      if (!box) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      box.scrollTo({ top: box.scrollHeight, behavior: reduce ? "auto" : "smooth" });
    } else {
      bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [turns.length, pending, variant]);

  const disabled = status !== null && !status.enabled;
  const inputDisabled = variant === "dock" ? disabled : mode === "do" ? !canAct : disabled;

  const newChat = () => {
    commitTurns([]);
    setError(null);
    setFailedQuestion(null);
    setQuestion("");
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // nothing to clean
    }
    if (syncUrl) {
      const url = new URL(window.location.href);
      url.searchParams.delete("q");
      window.history.replaceState(null, "", url);
    }
    textarea.current?.focus();
  };

  /** Leave the course scope without losing the thread already on screen. */
  const clearScope = () => {
    setCourseSlug(null);
    if (syncUrl) {
      const url = new URL(window.location.href);
      url.searchParams.delete("course");
      window.history.replaceState(null, "", url);
    }
  };

  const header =
    variant === "page" ? (
      <header className={pageStyles.header}>
        <div className={pageStyles.headerRow}>
          <div>
            <p className={pageStyles.eyebrow}>Study assistant</p>
            <h1 className={pageStyles.title}>Ask the catalogue</h1>
          </div>
          {turns.length > 0 && (
            <button type="button" className={pageStyles.newChat} onClick={newChat}>
              New chat
            </button>
          )}
        </div>
        <p className={pageStyles.lede}>
          Ask about a subject and the answer is built from the lesson transcripts, PDFs and notes inside
          the courses, with every claim linked to its file. Ask about Syncourse itself — content types,
          access, downloads, accounts or navigation — and it answers from the site&rsquo;s own guide.
          When nothing matches, it says so instead of guessing.
        </p>
        {status && (
          <p className={pageStyles.provenance}>
            {status.mode === "llm" ? (
              <>
                Written by <strong>{status.provider}</strong> · <span>{status.model}</span>
              </>
            ) : (
              <>Answers are quoted straight from the catalogue, with no model in between.</>
            )}
            {status.viewer && (
              <>
                {" "}
                · {status.viewer.premium ? "Premium" : "Member"} allowance:{" "}
                <strong>{status.viewer.remaining}</strong> of {status.viewer.cap} questions left today.
              </>
            )}
          </p>
        )}
      </header>
    ) : (
      <header className={dockStyles.header}>
        <div className={dockStyles.identity}>
          <span className={dockStyles.orb} aria-hidden>
            <Sparkles size={17} strokeWidth={1.8} />
          </span>
          <div className={dockStyles.titles}>
            <h2 className={dockStyles.title}>Study assistant</h2>
            <p className={dockStyles.subtitle}>
              <span className={`${dockStyles.dot} ${disabled ? dockStyles.dotOff : ""}`} aria-hidden />
              {status === null
                ? "Connecting…"
                : disabled
                  ? "Switched off right now"
                  : status.viewer
                    ? `${status.viewer.remaining} of ${status.viewer.cap} left today`
                    : status.mode === "llm"
                      ? `Answers by ${status.provider ?? "AI"}`
                      : "Quoted from the catalogue"}
            </p>
          </div>
        </div>
        <div className={dockStyles.headActions}>
          {turns.length > 0 && (
            <button type="button" className={dockStyles.headBtn} onClick={newChat} title="New chat" aria-label="New chat">
              <span className={dockStyles.newLabel}>New</span>
            </button>
          )}
          {onToggleExpand && (
            <button
              type="button"
              className={`${dockStyles.headBtn} ${dockStyles.expandBtn}`}
              onClick={onToggleExpand}
              title={expanded ? "Restore size" : "Expand"}
              aria-label={expanded ? "Restore assistant size" : "Expand assistant"}
              aria-pressed={expanded}
            >
              {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          )}
          <Link
            href="/assistant"
            className={dockStyles.headBtn}
            title="Open the full assistant page"
            aria-label="Open the full assistant page"
          >
            <ArrowUpRight size={16} />
          </Link>
          <button
            type="button"
            className={dockStyles.headBtn}
            onClick={onClose}
            title="Close assistant"
            aria-label="Close assistant"
          >
            <X size={16} />
          </button>
        </div>
      </header>
    );

  const scope = courseSlug ? (
    <div className={pageStyles.scope}>
      <span>
        Answering inside{" "}
        <Link href={`/courses/${courseSlug}`} className={pageStyles.inlineLink}>
          {initialCourseTitle ?? "this course"}
        </Link>
      </span>
      <button type="button" className={pageStyles.scopeClear} onClick={clearScope}>
        Ask the whole catalogue instead
      </button>
    </div>
  ) : null;

  const modeBar =
    canAct && variant === "page" ? (
      <div className={pageStyles.modeBar}>
        <button
          type="button"
          className={`${pageStyles.modeBtn} ${mode === "ask" ? pageStyles.modeBtnOn : ""}`}
          onClick={() => setMode("ask")}
          aria-pressed={mode === "ask"}
        >
          Ask
        </button>
        <button
          type="button"
          className={`${pageStyles.modeBtn} ${mode === "do" ? pageStyles.modeBtnOn : ""}`}
          onClick={() => setMode("do")}
          aria-pressed={mode === "do"}
        >
          Add to catalogue
        </button>
        <span className={pageStyles.modeHint}>
          {mode === "do" ? "Writes ask for confirmation first." : "Read-only answers from the catalogue."}
        </span>
      </div>
    ) : null;

  const suggestions =
    turns.length === 0 && !pending ? (
      <section className={pageStyles.suggestions} aria-label="Example questions">
        {(mode === "do" && canAct
          ? ACTION_SUGGESTIONS
          : courseSlug
            ? SCOPED_SUGGESTIONS
            : SUGGESTIONS
        ).map((s) => (
          <button
            key={s}
            type="button"
            className={pageStyles.chip}
            onClick={() => void run(s)}
            disabled={mode === "ask" && disabled}
          >
            {s}
          </button>
        ))}
      </section>
    ) : null;

  const thread = (
    <section className={pageStyles.thread} aria-live="polite" aria-busy={pending}>
      {turns.map((turn, i) =>
        turn.role === "user" ? (
          <div key={i} className={`${pageStyles.turn} ${pageStyles.turnUser}`}>
            <p className={pageStyles.userText}>{turn.content}</p>
          </div>
        ) : (
          <AssistantTurn
            key={i}
            turn={turn}
            turnIndex={i}
            dock={variant === "dock"}
            onConfirm={confirmAction}
            onCancel={cancelAction}
          />
        ),
      )}

      {pending && (
        <div className={`${pageStyles.turn} ${pageStyles.turnAssistant}`}>
          <div className={pageStyles.result}>
            <p className={pageStyles.thinking}>
              <span className={pageStyles.dot} />
              {mode === "do" ? "Checking what that would write…" : "Reading the course transcripts…"}
            </p>
          </div>
        </div>
      )}
      <div ref={bottom} />
    </section>
  );

  const errorBox = error ? (
    <div className={pageStyles.error} role="alert">
      <span>{error}</span>
      {failedQuestion && (
        <button type="button" className={pageStyles.retry} onClick={() => void ask(failedQuestion)}>
          Try again
        </button>
      )}
    </div>
  ) : null;

  const followUps =
    turns.length > 0 && !pending && !error && mode === "ask" ? (
      <div className={pageStyles.followUps}>
        {FOLLOW_UPS.map((s) => (
          <button key={s} type="button" className={pageStyles.chip} onClick={() => void ask(s)}>
            {s}
          </button>
        ))}
      </div>
    ) : null;

  const composer = (
    <form
      className={`${pageStyles.composer} ${variant === "dock" ? dockStyles.composer : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        void run(question);
      }}
    >
      <label className={pageStyles.srOnly} htmlFor={inputId}>
        {mode === "do" ? "What should I add?" : turns.length > 0 ? "Ask a follow-up" : "Your question"}
      </label>
      <textarea
        id={inputId}
        ref={textarea}
        className={pageStyles.input}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void run(question);
          }
        }}
        rows={turns.length > 0 ? 2 : 3}
        maxLength={mode === "do" ? 600 : 500}
        placeholder={
          mode === "do"
            ? 'create course "Title" by Instructor'
            : turns.length > 0
              ? "Ask a follow-up…"
              : "What do you want to learn or check?"
        }
        disabled={inputDisabled}
      />
      <div className={pageStyles.actions}>
        <span className={pageStyles.meta}>
          {mode === "do"
            ? "Writes are confirmed before they run"
            : variant === "dock"
              ? "Enter to send · Shift + Enter for a new line"
              : `${question.length}/500 · Enter to send · Shift + Enter for a new line`}
        </span>
        <button
          type="submit"
          className={pageStyles.button}
          disabled={pending || inputDisabled || question.trim().length < 3}
        >
          {pending
            ? mode === "do"
              ? "Preparing…"
              : "Reading…"
            : mode === "do"
              ? "Prepare"
              : turns.length > 0
                ? "Follow up"
                : "Ask"}
        </button>
      </div>
    </form>
  );

  if (variant === "dock") {
    return (
      <div className={dockStyles.chat}>
        {header}
        {scope && <div className={dockStyles.scopeWrap}>{scope}</div>}
        <div ref={scrollBox} className={dockStyles.scroll}>
          {suggestions}
          {thread}
          {errorBox}
          {followUps}
        </div>
        {composer}
      </div>
    );
  }

  return (
    <>
      {header}
      {scope}
      {modeBar}
      {suggestions}
      {thread}
      {errorBox}
      {followUps}
      {composer}
      <p className={pageStyles.footerNote}>
        No luck?{" "}
        <Link href="/search" className={pageStyles.inlineLink}>
          Search the whole catalogue
        </Link>{" "}
        or ask a different way — a tool name, a subject or a lecturer works best.
      </p>
    </>
  );
}

/**
 * One assistant turn. Answers keep their sources; a write proposal is a card
 * with Confirm/Cancel, and a completed write is a short receipt.
 */
function AssistantTurn({
  turn,
  turnIndex,
  dock,
  onConfirm,
  onCancel,
}: {
  turn: Extract<Turn, { role: "assistant" }>;
  turnIndex: number;
  /** The floating dock: an inline citation must open the course, not just scroll. */
  dock?: boolean;
  onConfirm: (turnIndex: number, token: string) => void;
  onCancel: (turnIndex: number) => void;
}) {
  if (turn.answer) return <AnswerCard answer={turn.answer} turnIndex={turnIndex} dock={dock} />;

  if (turn.action) {
    return (
      <div className={`${pageStyles.turn} ${pageStyles.turnAssistant}`}>
        <div className={pageStyles.result}>
          <div className={pageStyles.answerHead}>
            <span className={pageStyles.badge}>Done</span>
          </div>
          <p className={pageStyles.answer}>{turn.action.message}</p>
          {turn.action.url && (
            <Link href={turn.action.url} className={pageStyles.inlineLink}>
              Open it →
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (turn.proposal) {
    return (
      <div className={`${pageStyles.turn} ${pageStyles.turnAssistant}`}>
        <div className={pageStyles.result}>
          <div className={pageStyles.answerHead}>
            <span className={pageStyles.badge}>{turn.proposal.token ? "Needs confirmation" : "How to phrase it"}</span>
          </div>
          <p className={pageStyles.answer} style={{ whiteSpace: "pre-wrap" }}>
            {turn.proposal.token ? turn.proposal.summary : turn.proposal.reply}
          </p>
          {turn.proposal.token && (
            <>
              <div className={pageStyles.confirmRow}>
                <button
                  type="button"
                  className={pageStyles.button}
                  onClick={() => onConfirm(turnIndex, turn.proposal!.token!)}
                >
                  Confirm
                </button>
                <button type="button" className={pageStyles.ghostButton} onClick={() => onCancel(turnIndex)}>
                  Cancel
                </button>
              </div>
              <p className={pageStyles.meta}>
                Nothing is written until you confirm. The confirmation expires in 10 minutes.
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`${pageStyles.turn} ${pageStyles.turnAssistant}`}>
      <div className={pageStyles.result}>
        <div className={pageStyles.answer}>
          <p>{turn.content}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * One assistant turn. The answer text is rendered with its `[n]` references
 * turned into links to the matching source, so a claim and its evidence are one
 * gesture apart.
 */
function AnswerCard({ answer, turnIndex, dock }: { answer: Answer; turnIndex: number; dock?: boolean }) {
  const citationFor = (n: number) => answer.citations.find((c) => c.index === n);

  return (
    <div className={`${pageStyles.turn} ${pageStyles.turnAssistant}`}>
      <div className={pageStyles.result}>
        <div className={pageStyles.answerHead}>
          <span className={pageStyles.badge}>
            {answer.scope === "product"
              ? answer.mode === "llm"
                ? `Answered by ${answer.provider ?? "an AI model"}`
                : "From the Syncourse guide"
              : answer.mode === "llm"
                ? `Written by ${answer.provider ?? "an AI model"}`
                : "Quoted from the catalogue"}
          </span>
          {answer.notice && <span className={pageStyles.noticeInline}>{answer.notice}</span>}
        </div>

        <div className={pageStyles.answer}>
          {answer.answer.split(/\n{2,}/).map((block, i) => (
            <p key={i}>{withCitationLinks(block, turnIndex, citationFor, dock)}</p>
          ))}
        </div>

        {answer.citations.length > 0 && (
          <div className={pageStyles.sources}>
            <h2 className={pageStyles.h2}>Where this came from</h2>
            <ol className={pageStyles.sourceList}>
              {answer.citations.map((c) => (
                <li key={`${c.courseId}-${c.index}`} id={`cite-${turnIndex}-${c.index}`} className={pageStyles.source}>
                  <span className={pageStyles.sourceIndex}>[{c.index}]</span>
                  <div>
                    <Link href={c.url} className={pageStyles.sourceTitle}>
                      {c.courseTitle}
                    </Link>
                    <p className={pageStyles.sourceWhere}>
                      {KIND_LABEL[c.kind] ?? c.kind}
                      {c.moduleTitle ? ` · ${c.moduleTitle}` : ""}
                      {c.name && !c.name.startsWith("entry:") ? ` · ${c.name}` : ""}
                    </p>
                    <p className={pageStyles.snippet}>“{c.snippet}”</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}

        {answer.courses.length > 0 && (
          <div className={pageStyles.courses}>
            <h2 className={pageStyles.h2}>Courses to open</h2>
            <ul className={pageStyles.courseList}>
              {answer.courses.map((c) => (
                <li key={c.id} className={pageStyles.course}>
                  <Link href={`/courses/${c.slug}`} className={pageStyles.courseLink}>
                    <span className={pageStyles.courseTitle}>{c.title}</span>
                    <span className={pageStyles.courseMeta}>
                      {c.level}
                      {c.ratingAvg > 0 ? ` · ${c.ratingAvg.toFixed(1)}★` : ""}
                      {c.locked ? " · premium" : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {!answer.premiumActive && answer.courses.some((c) => c.locked) && (
              <p className={pageStyles.meta}>
                Premium courses are listed but their text is never quoted here.{" "}
                <Link href="/premium" className={pageStyles.inlineLink}>
                  See plans
                </Link>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** `[2]` becomes a link to source 2 of this turn; an orphan stays plain text. */
function withCitationLinks(
  text: string,
  turnIndex: number,
  citationFor: (n: number) => Citation | undefined,
  navigate = false,
): ReactNode[] {
  return text.split(/(\[\d{1,2}\])/g).map((part, i) => {
    const match = /^\[(\d{1,2})\]$/.exec(part);
    if (!match) return part;
    const n = Number(match[1]);
    const citation = citationFor(n);
    if (!citation) return part;
    // The page can jump to the source card and highlight it. The dock is a
    // small panel, so the reader expects the course to open — an in-panel jump
    // looked like nothing happened.
    if (navigate) {
      return (
        <Link key={i} href={citation.url} className={pageStyles.citeRef}>
          {part}
        </Link>
      );
    }
    return (
      <a key={i} href={`#cite-${turnIndex}-${n}`} className={pageStyles.citeRef}>
        {part}
      </a>
    );
  });
}
