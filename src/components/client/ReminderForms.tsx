"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { addMonths } from "@/lib/domain/preventive";
import { describeDue, describeRepeat, REMINDER_GROUPS, REMINDER_TYPE_CODES, REMINDER_TYPES, type ExamReminder } from "@/lib/domain/reminders";
import { formatDate } from "@/lib/format";
import { buttonClass, inputClass } from "@/components/ui";
import { callApi } from "./api";

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
const REPEATS = [3, 6, 12, 24, 36, 60, 120];
const QUICK = [[1, "1 month"], [3, "3 months"], [6, "6 months"], [12, "1 year"], [24, "2 years"]] as const;
const link = "tap rounded-lg px-2 text-accent disabled:opacity-50";

/** When it is due: a date, or "in 6 months", and how often it repeats (left out: it is asked once). */
export function DueDateFields(props: {
  dueOn: string;
  repeat?: string;
  onChange: (patch: { dueOn?: string; repeat?: string }) => void;
  label?: string;
  required?: boolean;
}) {
  const current = Number(props.repeat);
  const repeats = current && !REPEATS.includes(current) ? [...REPEATS, current].sort((a, b) => a - b) : REPEATS;
  return (
    <>
      <div>
        <label>
          <span className="mb-1 block text-xs text-ink-2">{props.label ?? "Due on"}</span>
          <input required={props.required} type="date" min="2000-01-01" max="2100-12-31" value={props.dueOn} onChange={(e) => props.onChange({ dueOn: e.target.value })} className={inputClass} />
        </label>
        <p className="mt-1 flex flex-wrap items-center gap-x-1 text-xs text-ink-2">
          or in
          {QUICK.map(([months, label]) => (
            <button key={months} type="button" className="tap rounded-lg px-1.5 text-accent" onClick={() => props.onChange({ dueOn: addMonths(today(), months) })}>{label}</button>
          ))}
        </p>
      </div>
      {props.repeat !== undefined && (
        <label>
          <span className="mb-1 block text-xs text-ink-2">Repeats</span>
          <select value={props.repeat} onChange={(e) => props.onChange({ repeat: e.target.value })} className={inputClass}>
            <option value="">Just once</option>
            {repeats.map((m) => <option key={m} value={m}>{describeRepeat(m)!.replace(/^e/, "E")}</option>)}
          </select>
        </label>
      )}
    </>
  );
}

/** An exam name to offer while typing, with its type. */
export interface ReminderSuggestion {
  title: string;
  exam_type: string;
}

function ReminderForm(props: {
  /** The reminder being changed; otherwise a new one. */
  reminder?: ExamReminder;
  /** Who a new one can be for. */
  people: { id: string; display_name: string }[];
  suggestions: ReminderSuggestion[];
  /** What a new one starts with, e.g. the exam it was opened from. */
  initial?: ReminderSuggestion;
  onSaved?: (summary: string) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const listId = useId();
  const r = props.reminder;
  const [personId, setPersonId] = useState(props.people.length === 1 ? props.people[0].id : "");
  const [title, setTitle] = useState(r?.title ?? props.initial?.title ?? "");
  const [examType, setExamType] = useState(r?.exam_type ?? props.initial?.exam_type ?? "other");
  const [dueOn, setDueOn] = useState(r?.due_on ?? "");
  const [repeat, setRepeat] = useState(r?.repeat_months ? String(r.repeat_months) : "");
  const [notes, setNotes] = useState(r?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const body = { title: title.trim(), examType, dueOn, repeatMonths: repeat ? Number(repeat) : null, notes: notes.trim() || null };
    const result = r
      ? await callApi("PATCH", `/api/reminders/${r.id}`, body)
      : await callApi("POST", `/api/members/${personId}/reminders`, body);
    setSaving(false);
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    props.onSaved?.(`${body.title} is due on ${formatDate(dueOn)}`);
    props.onClose();
    router.refresh();
  }

  return (
    <form onSubmit={save} className="mt-2 basis-full space-y-3 rounded-xl border border-border bg-surface-2 p-3 text-sm">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!r && props.people.length > 1 && (
          <label className="sm:col-span-2">
            <span className="mb-1 block text-xs text-ink-2">Who</span>
            <select required value={personId} onChange={(e) => setPersonId(e.target.value)} className={inputClass}>
              <option value="">Choose…</option>
              {props.people.map((p) => <option key={p.id} value={p.id}>{p.display_name}</option>)}
            </select>
          </label>
        )}
        <label>
          <span className="mb-1 block text-xs text-ink-2">What is due</span>
          <input
            required maxLength={200} list={listId} value={title} placeholder="e.g. Blood test, MRI, Dr. Costa" className={inputClass}
            onChange={(e) => {
              setTitle(e.target.value);
              const known = props.suggestions.find((s) => s.title === e.target.value);
              if (known) setExamType(known.exam_type);
            }}
          />
          <datalist id={listId}>{props.suggestions.map((s) => <option key={s.title} value={s.title} />)}</datalist>
        </label>
        <label>
          <span className="mb-1 block text-xs text-ink-2">Type</span>
          <select value={examType} onChange={(e) => setExamType(e.target.value)} className={inputClass}>
            {(Object.keys(REMINDER_GROUPS) as (keyof typeof REMINDER_GROUPS)[]).map((group) => (
              <optgroup key={group} label={REMINDER_GROUPS[group]}>
                {REMINDER_TYPE_CODES.filter((code) => REMINDER_TYPES[code].group === group).map((code) => <option key={code} value={code}>{REMINDER_TYPES[code].label}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <DueDateFields
          required dueOn={dueOn} repeat={r?.request_document_id ? undefined : repeat}
          onChange={(patch) => {
            if (patch.dueOn !== undefined) setDueOn(patch.dueOn);
            if (patch.repeat !== undefined) setRepeat(patch.repeat);
          }}
        />
        <label className="sm:col-span-2">
          <span className="mb-1 block text-xs text-ink-2">Note (optional)</span>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="e.g. asked for by Dr. Costa, fasting" className={inputClass} />
        </label>
      </div>
      {error && <p role="alert" className="text-critical-ink">{error}</p>}
      <div className="flex gap-2">
        <button disabled={saving} className={buttonClass.primary}>{saving ? "Saving…" : "Save reminder"}</button>
        <button type="button" onClick={props.onClose} className={buttonClass.secondary}>Cancel</button>
      </div>
    </form>
  );
}

/**
 * "+ Set a due date": say when an exam, lab test or appointment is due.
 * compact: a small link beside an exam or document, instead of a button.
 */
export function AddReminder(props: {
  people: { id: string; display_name: string }[];
  suggestions?: ReminderSuggestion[];
  initial?: ReminderSuggestion;
  label?: string;
  compact?: boolean;
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(props.startOpen));
  const [saved, setSaved] = useState<string | null>(null);
  if (open) {
    return <ReminderForm people={props.people} suggestions={props.suggestions ?? []} initial={props.initial} onSaved={setSaved} onClose={() => setOpen(false)} />;
  }
  return (
    <>
      <button type="button" className={props.compact ? link : buttonClass.primary} onClick={() => { setSaved(null); setOpen(true); }}>
        {props.label ?? "+ Set a due date"}
      </button>
      {/* It can be months away, so the lists of what is due soon may not show it. */}
      {saved && <p role="status" className="mt-2 basis-full text-sm text-good-ink"><span aria-hidden>✓ </span>{saved}. It is in Reminders.</p>}
    </>
  );
}

/**
 * The one due date of a whole exam request, for all its exams together: shows
 * it, and lets the person and the Super Admin set, change or remove it.
 */
export function RequestDueDate(props: { requestId: string; memberId: string; dueOn: string | null; examCount: number; canUpdate: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(date: string | null) {
    setBusy(true);
    setError(null);
    const result = await callApi("PUT", `/api/documents/${props.requestId}/due-date`, { dueOn: date });
    setBusy(false);
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    setOpen(false);
    router.refresh();
  }

  if (open) {
    return (
      <form onSubmit={(e) => { e.preventDefault(); save(dueOn); }} className="mt-2 basis-full space-y-3 rounded-xl border border-border bg-surface-2 p-3 text-sm">
        <DueDateFields required label={props.examCount > 1 ? `Due date for all ${props.examCount} exams` : "Due on"} dueOn={dueOn} onChange={(patch) => setDueOn(patch.dueOn ?? "")} />
        {error && <p role="alert" className="text-critical-ink">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className={buttonClass.primary}>{busy ? "Saving…" : "Save due date"}</button>
          <button type="button" onClick={() => setOpen(false)} className={buttonClass.secondary}>Cancel</button>
          {props.dueOn && <button type="button" disabled={busy} className="tap rounded-lg px-2 text-ink-2 hover:text-critical-ink disabled:opacity-50" onClick={() => save(null)}>Remove</button>}
        </div>
      </form>
    );
  }
  if (!props.dueOn && !props.canUpdate) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1 text-sm">
      {props.dueOn && (
        <Link href={`/m/${props.memberId}/reminders`} className="tap text-ink">
          <strong className="font-medium">Due {formatDate(props.dueOn)}</strong><span className="ml-1 text-ink-2">· {describeDue({ kind: "reminder", dueOn: props.dueOn }).toLowerCase()}</span>
        </Link>
      )}
      {props.canUpdate && (
        <button type="button" className={link} onClick={() => { setDueOn(props.dueOn ?? ""); setError(null); setOpen(true); }}>
          {props.dueOn ? "Change" : props.examCount > 1 ? `Set due date for all ${props.examCount} exams` : "Set due date"}
        </button>
      )}
    </p>
  );
}

/** Mark done, change or delete one reminder. */
export function ReminderActions({ reminder }: { reminder: ExamReminder }) {
  const router = useRouter();
  const [mode, setMode] = useState<"done" | "change" | null>(null);
  const [doneOn, setDoneOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/reminders/${reminder.id}`;

  async function send(method: "PATCH" | "DELETE", body?: unknown) {
    setBusy(true);
    setError(null);
    const result = await callApi(method, url, body);
    setBusy(false);
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    setMode(null);
    router.refresh();
  }

  if (mode === "change") {
    return <div className="basis-full"><ReminderForm reminder={reminder} people={[]} suggestions={[]} onClose={() => setMode(null)} /></div>;
  }
  if (mode === "done") {
    return (
      <form
        className="flex basis-full flex-wrap items-end gap-2 rounded-xl border border-border bg-surface-2 p-3"
        onSubmit={(e) => { e.preventDefault(); send("PATCH", { doneOn }); }}
      >
        <label>
          <span className="mb-1 block text-xs text-ink-2">Done on</span>
          <input required type="date" value={doneOn} max={today()} onChange={(e) => setDoneOn(e.target.value)} className={`${inputClass} w-auto`} />
        </label>
        <button disabled={busy} className={buttonClass.primary}>{busy ? "Saving…" : "Mark done"}</button>
        <button type="button" onClick={() => setMode(null)} className={buttonClass.secondary}>Cancel</button>
        {reminder.repeat_months && <p className="basis-full text-xs text-ink-2">Repeats {describeRepeat(reminder.repeat_months)}: the next date is set from this one.</p>}
        {error && <p role="alert" className="basis-full text-critical-ink">{error}</p>}
      </form>
    );
  }
  return (
    <span className="ml-auto flex flex-wrap items-center gap-1 text-xs">
      {error && <span role="alert" className="text-critical-ink">{error}</span>}
      {reminder.request_document_id ? (
        // Done when its exams are, so they are what gets marked.
        <>
          <Link href={`/m/${reminder.member_id}/exam-requests`} className={link}>See exams</Link>
          {!reminder.done && <button type="button" className={link} onClick={() => setMode("change")}>Change</button>}
        </>
      ) : reminder.done ? (
        <button type="button" disabled={busy} className={link} onClick={() => send("PATCH", { done: false })}>Not done after all</button>
      ) : (
        <>
          <button type="button" className={link} onClick={() => { setDoneOn(today()); setMode("done"); }}>Mark done</button>
          <button type="button" className={link} onClick={() => setMode("change")}>Change</button>
        </>
      )}
      <button
        type="button" disabled={busy} className="tap rounded-lg px-2 text-ink-2 hover:text-critical-ink disabled:opacity-50"
        onClick={() => { if (window.confirm(`Delete the reminder for ${reminder.title}?`)) send("DELETE"); }}
      >
        Delete
      </button>
    </span>
  );
}
