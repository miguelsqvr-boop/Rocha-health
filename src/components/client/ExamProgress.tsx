"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { describeProgress, EXAM_STATUSES, type ExamProgressValue, type ExamStatus } from "@/lib/domain/exams";
import { formatDate } from "@/lib/format";
import { Badge, buttonClass, cx, inputClass } from "@/components/ui";
import { callApi } from "./api";

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time

/** A filed document that can be chosen as an exam's result. */
export interface ResultChoice {
  id: string;
  label: string;
  document_date: string | null;
}

export function ExamStatusBadge({ status }: { status: ExamStatus }) {
  if (status === "done") return <Badge tone="good"><span aria-hidden>✓</span>Done</Badge>;
  if (status === "scheduled") return <Badge tone="accent"><span aria-hidden>◷</span>Booked</Badge>;
  return <Badge><span aria-hidden>○</span>To do</Badge>;
}

interface RequestedExam {
  id: string;
  name: string;
  bodySite: string | null;
  value: ExamProgressValue;
  resultDocumentId: string | null;
}

/**
 * One thing to do on a request, an exam or all its lab tests together: its
 * status, when and where, and (for the person and the Super Admin) a quick way
 * to change them: tap Done or Booked, adjust the date and place, Save.
 */
export function ExamProgressRow(props: {
  name: string;
  /** One exam, or the request's lab tests, which are updated together. */
  exams: RequestedExam[];
  status: ExamStatus;
  typeLabels: string[];
  places: string[];
  canUpdate: boolean;
  dimmed?: boolean;
  /** The linked results (title and date as the viewer may see them). */
  results: { id: string; choice: ResultChoice | null }[];
  /** Documents of the same person that could be the result. */
  resultChoices: ResultChoice[];
  memberId: string;
  /** Due date set for one of these exams alone, in Reminders (usually the whole request has one). */
  dueOn: string | null;
}) {
  const [editing, setEditing] = useState<ExamStatus | null>(null);
  const { exams, status } = props;
  const several = exams.length > 1;
  const done = exams.filter((e) => e.value.status === "done");
  // What a change applies to: what is still open; once all is done, everything.
  const targets = done.length < exams.length ? exams.filter((e) => e.value.status !== "done") : exams;
  const v = targets.find((e) => e.value.status === status)?.value ?? exams[0].value;
  const notes = [...new Set(exams.flatMap((e) => e.value.notes ?? []))];
  const sameNotes = new Set(targets.map((e) => e.value.notes ?? "")).size === 1;
  const linked = [...new Set(targets.map((e) => e.resultDocumentId))];
  return (
    <li className={cx("py-2", props.dimmed && "opacity-60")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ExamStatusBadge status={status} />
        <span className="text-ink">{props.name}</span>
        {!several && exams[0].bodySite && <span className="text-ink-2">· {exams[0].bodySite}</span>}
        <span className="ml-auto flex flex-wrap gap-1">{props.typeLabels.map((label) => <Badge key={label}>{label}</Badge>)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-xs text-ink-2">
        <span>{describeProgress(v, { withStatus: false })}</span>
        {several && done.length > 0 && done.length < exams.length && <span>{done.length} of {exams.length} tests already done</span>}
        {props.dueOn && status !== "done" && (
          <Link href={`/m/${props.memberId}/reminders`} className="tap text-accent">Due {formatDate(props.dueOn)}</Link>
        )}
        {notes.map((note) => <span key={note} className="italic">“{note}”</span>)}
        {props.results.map(({ id, choice }) => (
          <span key={id}>
            Result:{" "}
            <a href={`/api/documents/${id}/file`} target="_blank" rel="noreferrer" className="tap text-accent">
              {choice ? `${choice.label} · ${formatDate(choice.document_date)}` : "View"}
            </a>
          </span>
        ))}
        {props.canUpdate && !editing && (
          <span className="ml-auto flex gap-1">
            {status !== "done" && (
              <button type="button" className="tap rounded-lg px-2 text-accent" onClick={() => setEditing("done")}>Mark done</button>
            )}
            {status === "to_do" && (
              <button type="button" className="tap rounded-lg px-2 text-accent" onClick={() => setEditing("scheduled")}>Booked</button>
            )}
            {status !== "to_do" && (
              <button type="button" className="tap rounded-lg px-2 text-accent" onClick={() => setEditing(status)}>Change</button>
            )}
          </span>
        )}
      </div>
      {several && (
        <details className="pl-1 text-xs text-ink-2">
          <summary className="tap cursor-pointer text-accent">Show the {exams.length} tests</summary>
          <ul className="space-y-1 pb-1">
            {exams.map((e) => (
              <li key={e.id} className="break-words">
                {e.name}{done.length < exams.length && e.value.status === "done" && <span className="text-good-ink"> · done</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {editing && (
        <ProgressForm
          examIds={targets.map((e) => e.id)}
          initial={{ ...v, status: editing, event_date: v.event_date ?? (editing === "done" ? today() : null) }}
          places={props.places}
          onClose={() => setEditing(null)}
          title={several ? props.name : undefined}
          keepNotes={!sameNotes}
          result={linked.length === 1 ? { current: linked[0], choices: props.resultChoices } : undefined}
        />
      )}
    </li>
  );
}

/** "Mark all done" for what isn't done yet on one request; count: how many things to do that is. */
export function MarkAllDone({ count, examIds, places }: { count: number; examIds: string[]; places: string[] }) {
  const [open, setOpen] = useState(false);
  if (count < 2) return null;
  return open ? (
    <ProgressForm
      examIds={examIds}
      initial={{ status: "done", event_date: today(), event_time: null, place: null, notes: null }}
      places={places}
      onClose={() => setOpen(false)}
      title={`All ${count} remaining exams`}
      keepNotes
    />
  ) : (
    <button type="button" className="tap mt-1 rounded-lg px-2 text-sm text-accent" onClick={() => setOpen(true)}>
      Mark all {count} as done…
    </button>
  );
}

function ProgressForm(props: {
  examIds: string[];
  initial: ExamProgressValue;
  places: string[];
  onClose: () => void;
  title?: string;
  /** Several exams with different notes: don't touch them. */
  keepNotes?: boolean;
  /** Which document reports the result (for "done"). */
  result?: { current: string | null; choices: ResultChoice[] };
}) {
  const router = useRouter();
  const listId = useId();
  const [status, setStatus] = useState<ExamStatus>(props.initial.status);
  const [date, setDate] = useState(props.initial.event_date ?? "");
  const [time, setTime] = useState(props.initial.event_time?.slice(0, 5) ?? "");
  const [place, setPlace] = useState(props.initial.place ?? "");
  const [notes, setNotes] = useState(props.initial.notes ?? "");
  const [resultId, setResultId] = useState(props.result?.current ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const future = status === "done" && date > today();

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (future) return setError("An exam can't be done on a future date. Choose Booked instead.");
    setSaving(true);
    setError(null);
    const result = await callApi("POST", "/api/exams/progress", {
      examIds: props.examIds,
      status,
      date: status === "to_do" ? null : date || null,
      time: status === "scheduled" ? time || null : null,
      place: status === "to_do" ? null : place.trim() || null,
      ...(props.keepNotes ? {} : { notes: notes.trim() }),
      // Only sent when it changed: the link marks the exam done with the result's date.
      ...(props.result && status === "done" && resultId !== (props.result.current ?? "") ? { resultDocumentId: resultId || null } : {}),
    });
    setSaving(false);
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    props.onClose();
    router.refresh();
  }

  return (
    <form onSubmit={save} className="mt-2 space-y-3 rounded-xl border border-border bg-surface-2 p-3 text-sm">
      {props.title && <p className="font-medium text-ink">{props.title}</p>}
      <div role="radiogroup" aria-label="Status" className="flex gap-1">
        {(["to_do", "scheduled", "done"] as const).map((s) => (
          <button
            key={s} type="button" role="radio" aria-checked={status === s}
            onClick={() => { setStatus(s); if (s === "done" && !date) setDate(today()); }}
            className={cx("tap flex-1 justify-center rounded-lg border px-3", status === s ? "border-accent bg-accent-soft font-medium text-accent" : "border-border bg-surface text-ink-2")}
          >
            {EXAM_STATUSES[s]}
          </button>
        ))}
      </div>
      {status !== "to_do" && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-[10rem_7rem_minmax(0,1fr)]">
          <label>
            <span className="mb-1 block text-xs text-ink-2">{status === "done" ? "Done on" : "Appointment"}</span>
            <input type="date" value={date} max={status === "done" ? today() : undefined} onChange={(e) => setDate(e.target.value)} className={inputClass} />
          </label>
          {status === "scheduled" ? (
            <label>
              <span className="mb-1 block text-xs text-ink-2">Time</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={inputClass} />
            </label>
          ) : <span className="hidden sm:block" />}
          <label className="col-span-2 sm:col-span-1">
            <span className="mb-1 block text-xs text-ink-2">Where</span>
            <input list={listId} value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Hospital, clinic or lab" className={inputClass} />
            <datalist id={listId}>{props.places.map((p) => <option key={p} value={p} />)}</datalist>
          </label>
        </div>
      )}
      {props.result && status === "done" && (props.result.choices.length > 0 || props.result.current) && (
        <label className="block">
          <span className="mb-1 block text-xs text-ink-2">Result document</span>
          <select
            value={resultId}
            onChange={(e) => {
              setResultId(e.target.value);
              // The result's date is when it was done.
              const chosen = props.result?.choices.find((c) => c.id === e.target.value);
              if (chosen?.document_date && chosen.document_date <= today()) setDate(chosen.document_date);
            }}
            className={inputClass}
          >
            <option value="">None linked</option>
            {props.result.current && !props.result.choices.some((c) => c.id === props.result!.current) && (
              <option value={props.result.current}>The linked document</option>
            )}
            {props.result.choices.map((c) => <option key={c.id} value={c.id}>{c.label} · {formatDate(c.document_date)}</option>)}
          </select>
        </label>
      )}
      {!props.keepNotes && (
        <label className="block">
          <span className="mb-1 block text-xs text-ink-2">Note (optional)</span>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. fasting, bring the request, results by email" maxLength={500} className={inputClass} />
        </label>
      )}
      {error && <p role="alert" className="text-critical-ink">{error}</p>}
      <div className="flex gap-2">
        <button disabled={saving} className={buttonClass.primary}>{saving ? "Saving…" : "Save"}</button>
        <button type="button" onClick={props.onClose} className={buttonClass.secondary}>Cancel</button>
      </div>
    </form>
  );
}
