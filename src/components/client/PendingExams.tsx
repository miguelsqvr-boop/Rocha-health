"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { describeMissing, type PossiblyDone } from "@/lib/documents/review";
import type { PendingCheck } from "@/lib/documents/pending-check";
import { formatDate } from "@/lib/format";
import { buttonClass, Spinner } from "@/components/ui";
import { callApi } from "./api";

interface Linked { exam_name: string; document_title: string; document_date: string | null }
interface MatchAnswer { linked?: Linked[]; suggestions?: PossiblyDone[]; failed?: boolean }

// Kept in this browser: ids and a hash only, never names or results.
const CHECKED = "exam-check:";
const DISMISSED = "exam-check-dismissed";

function stored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function store(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* private browsing: it is checked again next time */ }
}
function dismissedPairs(): string[] {
  try {
    const value: unknown = JSON.parse(stored(DISMISSED) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch { return []; }
}

/** Looks for results of exams to do in the records, leaving out the ones answered "no" here. */
export function matchExams(scope: { memberId: string } | { requestId: string }) {
  return callApi<MatchAnswer>("POST", "/api/exams/match", { ...scope, dismissed: dismissedPairs().slice(-500) });
}

const describeLinked = (linked: Linked[]) => linked.map((l) => `${l.exam_name} (${l.document_title}, ${formatDate(l.document_date)})`).join("; ");

/**
 * Where exams to do are listed: checks them against the results already in
 * the records, whichever was uploaded first. Clear matches are marked done and
 * said so; possible ones are asked about. The same records are checked once.
 */
export function PendingExamCheck({ checks }: { checks: (PendingCheck & { person?: string })[] }) {
  const router = useRouter();
  const started = useRef(false);
  const [checking, setChecking] = useState(false);
  const [linked, setLinked] = useState<Linked[]>([]);
  const [suggestions, setSuggestions] = useState<(PossiblyDone & { memberId: string; person?: string })[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const due = checks.filter((c) => stored(CHECKED + c.memberId) !== c.key);
    if (due.length === 0) return;
    (async () => {
      setChecking(true);
      for (const { memberId, key, person } of due) {
        const { ok, data } = await matchExams({ memberId });
        const found = data.suggestions ?? [];
        if (!ok || data.failed) setFailed(true);
        // Asked again next time while a question is open.
        else if (found.length === 0) store(CHECKED + memberId, key);
        if (found.length > 0) setSuggestions((s) => [...s, ...found.map((f) => ({ ...f, memberId, person }))]);
        if (data.linked?.length) {
          setLinked((l) => [...l, ...data.linked!]);
          router.refresh();
        }
      }
      setChecking(false);
    })();
  }, [checks, router]);

  if (!checking && !failed && linked.length === 0 && suggestions.length === 0) return null;
  return (
    <div className="space-y-3 rounded-2xl border border-border bg-surface p-5 text-sm">
      {checking && (
        <p role="status" className="flex items-center gap-2 text-ink-2"><span className="text-accent"><Spinner /></span>Checking whether any exam to do already has its result here…</p>
      )}
      {linked.length > 0 && (
        <p role="status" className="text-ink">
          <span aria-hidden>✓ </span><strong className="font-medium">Marked as done</strong>, because the result is already in the records: {describeLinked(linked)}.{" "}
          <span className="text-ink-2">If one is wrong, press Change on it under Exam Requests.</span>
        </p>
      )}
      <PossiblyDoneList items={suggestions} onAnswered={(item) => setSuggestions((s) => s.filter((x) => x !== item))} />
      {failed && !checking && <p role="status" className="text-ink-2">Not every exam to do could be checked against the results in the records. It is tried again the next time you open this page.</p>}
    </div>
  );
}

/** "Already done?": each exam with the document that may be its result, to confirm or not. */
function PossiblyDoneList<T extends PossiblyDone & { memberId: string; person?: string }>({ items, onAnswered }: { items: T[]; onAnswered: (item: T) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (items.length === 0) return error ? <p role="alert" className="text-critical-ink">{error}</p> : null;

  async function confirm(item: T) {
    setBusy(item.id);
    setError(null);
    const result = await callApi("POST", "/api/exams/complete", { memberId: item.memberId, kind: item.kind, ids: item.ids, documentId: item.document_id });
    setBusy(null);
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    onAnswered(item);
    router.refresh();
  }
  function dismiss(item: T) {
    store(DISMISSED, JSON.stringify([...dismissedPairs(), `${item.id}|${item.document_id}`].slice(-500)));
    onAnswered(item);
  }

  return (
    <div>
      <p className="font-medium text-ink">Already done?</p>
      <p className="text-ink-2">These are still to do, but a document in the records may be their result.</p>
      <ul className="mt-2 divide-y divide-border">
        {items.map((item) => (
          <li key={`${item.memberId}|${item.id}|${item.document_id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-64 break-words">
              <p className="text-ink">{item.person && `${item.person}: `}{item.name} <span className="text-ink-2">· {item.detail}</span></p>
              <p className="text-ink-2">
                Possible result:{" "}
                <a href={`/api/documents/${item.document_id}/file`} target="_blank" rel="noreferrer" className="tap text-accent">{item.document_title} · {formatDate(item.document_date)}</a>
              </p>
              {item.missing.length > 0 && <p className="text-ink-2">{describeMissing(item.missing)}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy !== null} className={buttonClass.primary} onClick={() => confirm(item)}>{busy === item.id && <Spinner />}Yes, it&apos;s done</button>
              <button type="button" disabled={busy !== null} className={buttonClass.secondary} onClick={() => dismiss(item)}>No, still to do</button>
            </div>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-critical-ink">{error}</p>}
    </div>
  );
}

/** "Find results": look again for this request's results among the person's documents. */
export function FindResults({ requestId, memberId }: { requestId: string; memberId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<(PossiblyDone & { memberId: string })[]>([]);
  async function find() {
    setBusy(true);
    setMessage(null);
    const { ok, data } = await matchExams({ requestId });
    const linked = data.linked ?? [];
    const found = data.suggestions ?? [];
    setBusy(false);
    setSuggestions(found.map((s) => ({ ...s, memberId })));
    setMessage(!ok
      ? (data.error ?? "Could not look for results.")
      : data.failed
        ? "Not every result found could be saved. Try again."
        : linked.length > 0
          ? `Marked done: ${describeLinked(linked)}.`
          : found.length > 0 ? null : "No results found in the records yet.");
    if (linked.length > 0) router.refresh();
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={find} className="tap rounded-lg px-2 text-sm text-accent disabled:opacity-50">
        {busy ? "Looking for results…" : "Find results"}
      </button>
      {message && <span role="status" className="text-xs text-ink-2">{message}</span>}
      {suggestions.length > 0 && (
        <div className="w-full rounded-xl border border-border p-3 text-sm">
          <PossiblyDoneList items={suggestions} onAnswered={(item) => setSuggestions((s) => s.filter((x) => x !== item))} />
        </div>
      )}
    </>
  );
}
