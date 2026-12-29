"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { DocumentReview, ReviewRequestedExam } from "@/lib/documents/review";
import type { IdentityAssessment } from "@/lib/domain/identity";
import { describeCheck } from "@/lib/domain/identity";
import { DOCUMENT_TYPE_CODES, DOCUMENT_TYPES } from "@/lib/domain/taxonomy";
import { parseNumeric } from "@/lib/domain/biomarkers";
import { buttonClass, cx, inputClass, Spinner } from "@/components/ui";
import { callApi } from "./api";
import { ReviewForm } from "./ReviewForm";
import { DoctorFields, ExamListEditor, cleanExams } from "./ExamFields";

export function ReviewPanel({ review, donePath }: { review: DocumentReview; donePath: string }) {
  const router = useRouter();
  return (
    <ReviewForm
      // The form copies the review into its state once; a fresh reading
      // ("Try reading it again") must start a new form, not keep stale values.
      key={`${review.status}:${review.extraction?.extracted_at ?? ""}`}
      review={review}
      selectedMemberId={review.member_id}
      onSaved={() => { router.push(donePath); router.refresh(); }}
      onCancelled={() => { router.push(donePath); router.refresh(); }}
    />
  );
}

export function DetailsEditor(props: {
  documentId: string;
  documentType: string | null;
  title: string | null;
  documentDate: string | null;
  provider: string | null;
  doctorName: string | null;
  specialty: string | null;
  requestedExams: ReviewRequestedExam[];
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    documentType: props.documentType ?? "other",
    title: props.title ?? "",
    documentDate: props.documentDate ?? "",
    provider: props.provider ?? "",
    doctorName: props.doctorName ?? "",
    specialty: props.specialty ?? "",
  });
  const [exams, setExams] = useState(props.requestedExams);
  const isExamRequest = form.documentType === "exam_request";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What is stored now, to say plainly whether there is anything left to save.
  const contents = (f: typeof form, list: ReviewRequestedExam[]) => JSON.stringify([f, cleanExams(list)]);
  const [stored, setStored] = useState(() => contents(form, props.requestedExams));
  const [saved, setSaved] = useState(false);
  const unsaved = contents(form, exams) !== stored;

  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await callApi<{ requestedExams?: ReviewRequestedExam[] }>("PATCH", `/api/documents/${props.documentId}/details`, {
      documentType: form.documentType,
      title: form.title || DOCUMENT_TYPES[form.documentType as keyof typeof DOCUMENT_TYPES]?.label || "Document",
      documentDate: form.documentDate || null,
      provider: form.provider || null,
      doctorName: form.doctorName.trim() || null,
      specialty: form.specialty || null,
      ...(isExamRequest ? { requestedExams: cleanExams(exams) } : {}),
    });
    setBusy(false);
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    // The list as it is in the database now, with the ids of added exams.
    const list = result.data.requestedExams ?? exams;
    setExams(list);
    setStored(contents(form, list));
    setSaved(true);
    router.refresh();
  }

  return (
    <form onSubmit={save}>
      {/* Nothing changes under a save that is on its way. */}
      <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="text-sm"><span className="mb-1 block text-ink-2">Type</span>
        <select value={form.documentType} onChange={(e) => setForm({ ...form, documentType: e.target.value })} className={inputClass}>
          {DOCUMENT_TYPE_CODES.map((code) => <option key={code} value={code}>{DOCUMENT_TYPES[code].label}</option>)}
        </select>
      </label>
      <label className="text-sm"><span className="mb-1 block text-ink-2">Title</span>
        <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={inputClass} />
      </label>
      <label className="text-sm"><span className="mb-1 block text-ink-2">Date</span>
        <input type="date" value={form.documentDate} onChange={(e) => setForm({ ...form, documentDate: e.target.value })} className={inputClass} />
      </label>
      <label className="text-sm"><span className="mb-1 block text-ink-2">Laboratory / provider</span>
        <input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} className={inputClass} />
      </label>
      <DoctorFields doctorName={form.doctorName} specialty={form.specialty} onChange={(patch) => setForm({ ...form, ...patch })} />
      {isExamRequest && <div className="sm:col-span-2"><ExamListEditor exams={exams} onChange={setExams} /></div>}
      </fieldset>
      {/* While something isn't saved, kept in view above the phone's tab bar. */}
      <div className={cx("mt-3 space-y-2", (unsaved || busy) && "sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 -mx-2 rounded-xl border border-border bg-surface/95 p-2 backdrop-blur lg:bottom-2")}>
        {error && <p role="alert" className="text-sm text-critical-ink"><strong>Not saved.</strong> {error}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={busy} className={unsaved || busy ? buttonClass.primary : buttonClass.secondary}>{busy ? <><Spinner />Saving…</> : "Save details"}</button>
          {!busy && !error && unsaved && <span role="status" className="text-sm text-ink">Your changes aren&apos;t saved yet.</span>}
          {!busy && !error && !unsaved && saved && <span role="status" className="text-sm text-good-ink">✓ Saved. The document has been re-filed.</span>}
        </div>
      </div>
    </form>
  );
}

/** Super Admin: move a filed document to the right person, with the same identity safeguard. */
export function MoveDocumentForm(props: {
  documentId: string;
  currentMemberId: string;
  members: { id: string; display_name: string }[];
  identity: IdentityAssessment | null;
}) {
  const router = useRouter();
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = to ? props.identity?.by_member[to] : undefined;
  const matches = check?.status === "match";
  const target = props.members.find((m) => m.id === to);

  async function move(event: React.FormEvent) {
    event.preventDefault();
    const result = await callApi("POST", `/api/documents/${props.documentId}/move`, { toMemberId: to, acknowledgeIdentity: !matches && acknowledged, reason: reason || undefined });
    if (!result.ok) return setError(result.data.error ?? "Could not move the document.");
    router.refresh();
  }

  return (
    <form onSubmit={move} className="space-y-3">
      <label className="block text-sm"><span className="mb-1 block text-ink-2">Move to</span>
        <select value={to} onChange={(e) => { setTo(e.target.value); setAcknowledged(false); }} className={inputClass}>
          <option value="">Choose a family member…</option>
          {props.members.filter((m) => m.id !== props.currentMemberId).map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
      </label>
      {target && (
        matches ? (
          <p className="text-sm text-good-ink">✓ The document's patient details match {target.display_name}.</p>
        ) : (
          <div role="alert" className="rounded-xl border-2 border-serious bg-serious/10 p-3 text-sm">
            <p className="font-medium text-ink">⚠ This document was not confirmed as {target.display_name}'s.</p>
            <ul className="mt-1 text-ink-2">{describeCheck(check).map((l) => <li key={l.text}>• {l.text}</li>)}</ul>
            <label className="mt-2 flex items-start gap-2 text-ink">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="mt-0.5" />
              I have checked and this document belongs to {target.display_name}.
            </label>
          </div>
        )
      )}
      <label className="block text-sm"><span className="mb-1 block text-ink-2">Reason (recorded in the audit log)</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Uploaded under the wrong person" className={inputClass} />
      </label>
      <button disabled={!to || (!matches && !acknowledged)} className={buttonClass.primary}>Move document</button>
      {error && <p role="alert" className="text-sm text-critical-ink">{error}</p>}
    </form>
  );
}

/** Inline correction of one extracted value (Super Admin). Audited as "HbA1c 5.6 → 5.4". */
export function ResultEditor(props: { resultId: string; value: number | null; text: string | null; unit: string | null; low: number | null; high: number | null; flag: string | null }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(props.value ?? props.text ?? ""));
  const [unit, setUnit] = useState(props.unit ?? "");
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const numeric = parseNumeric(value);
    const low = props.low, high = props.high;
    const flag = numeric === null ? props.flag : low !== null && numeric < low ? "low" : high !== null && numeric > high ? "high" : low !== null || high !== null ? "normal" : null;
    const result = await callApi("PATCH", `/api/results/${props.resultId}`, {
      value_numeric: numeric, value_text: numeric === null ? value : null, unit: unit || null,
      reference_low: low, reference_high: high, flag,
    });
    if (!result.ok) return setError(result.data.error ?? "Could not save.");
    setEditing(false);
    router.refresh();
  }

  if (!editing) return <button type="button" className="text-xs text-accent" onClick={() => setEditing(true)}>Correct</button>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <input aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} className={`${inputClass} w-20`} />
      <input aria-label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} className={`${inputClass} w-20`} />
      <button type="button" className="text-xs text-accent" onClick={save}>Save</button>
      <button type="button" className="text-xs text-ink-2" onClick={() => setEditing(false)}>Cancel</button>
      {error && <span className="text-xs text-critical-ink">{error}</span>}
    </span>
  );
}
