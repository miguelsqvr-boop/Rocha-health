"use client";

import { useEffect, useMemo, useState } from "react";
import type { DocumentReview, ExamToComplete, ReviewRequestedExam, ReviewResult } from "@/lib/documents/review";
import { describeCheck } from "@/lib/domain/identity";
import { buildFilingPath, DOCUMENT_TYPE_CODES, DOCUMENT_TYPES, documentTypeInfo } from "@/lib/domain/taxonomy";
import { parseNumeric } from "@/lib/domain/biomarkers";
import { formatDate, formatRange } from "@/lib/format";
import { isFutureDate } from "@/lib/validation";
import { buttonClass, inputClass, OriginalFileLinks, Spinner } from "@/components/ui";
import { callApi } from "./api";
import { reminderFromDocument } from "@/lib/domain/reminders";
import { DueDateFields } from "./ReminderForms";
import { DoctorFields, ExamListEditor, cleanExams } from "./ExamFields";

const RESULT_ROW_COLUMNS = "sm:grid-cols-[minmax(0,2fr)_6rem_6rem_minmax(0,1.5fr)_auto_auto]";

interface Props {
  review: DocumentReview;
  /** Member chosen in "Who is this for?" (null = let AI identify). */
  selectedMemberId: string | null;
  onSaved: (summary: { memberName: string; title: string; outOfRange: number; completed: string[] }) => void;
  onCancelled?: () => void;
}

/**
 * Review & confirm one document. Wrong-person protection: when the identity
 * check for the chosen person is not a clean match, saving requires an
 * explicit choice, and the server refuses without it.
 */
export function ReviewForm({ review, selectedMemberId, onSaved, onCancelled }: Props) {
  const identity = review.identity;
  const extraction = review.extraction;
  const candidates = review.candidates;
  const nameOf = (id: string | null) => candidates.find((c) => c.id === id);

  const initialMember = selectedMemberId ?? identity?.suggested_member_id ?? identity?.likely_member_id ?? (candidates.length === 1 ? candidates[0].id : null);
  const [memberId, setMemberId] = useState<string | null>(initialMember);
  const [acknowledged, setAcknowledged] = useState(false);
  const [documentType, setDocumentType] = useState(review.document_type ?? "other");
  const [title, setTitle] = useState(review.title ?? documentTypeInfo(review.document_type).label);
  const [documentDate, setDocumentDate] = useState(review.document_date ?? "");
  const [provider, setProvider] = useState(review.provider ?? "");
  const [doctorName, setDoctorName] = useState(extraction?.doctor_name ?? "");
  const [specialty, setSpecialty] = useState(extraction?.specialty ?? "");
  const [exams, setExams] = useState<ReviewRequestedExam[]>(extraction?.requested_exams ?? []);
  const isExamRequest = documentType === "exam_request";
  const [results, setResults] = useState<ReviewResult[]>(() =>
    [...(extraction?.results ?? [])].sort((a, b) => Number(b.confidence === "needs_review") - Number(a.confidence === "needs_review")),
  );
  // Optional: when the next one is due.
  const [nextDue, setNextDue] = useState("");
  const [nextRepeat, setNextRepeat] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = memberId ? identity?.by_member[memberId] : undefined;
  const status = check?.status ?? "unchecked";
  const selected = nameOf(memberId);
  const suggested = identity?.suggested_member_id && identity.suggested_member_id !== memberId ? nameOf(identity.suggested_member_id) : undefined;
  const needsReview = results.filter((r) => r.confidence === "needs_review").length;
  const filing = useMemo(() => buildFilingPath(documentType, documentDate || null), [documentType, documentDate]);
  // Records are dated by the document itself, never by when it was uploaded.
  const dateProblem = !documentDate
    ? "Enter the date printed on the document (sample collection or report date). Its results are dated with it."
    : isFutureDate(documentDate)
      ? "The document's date can't be in the future."
      : null;

  // Which exams to do this result reports, for the details as they stand.
  const examsKey = memberId && !isExamRequest && !dateProblem ? [review.id, memberId, documentType, documentDate].join("|") : null;
  const [examCheck, setExamCheck] = useState<{ key: string; exams: ExamToComplete[] | null } | null>(null);
  const [notDone, setNotDone] = useState<string[]>([]);
  const examsFound = examCheck?.key === examsKey ? examCheck : null;
  useEffect(() => {
    if (!examsKey) return;
    let current = true;
    // Waits for a date being typed.
    const timer = setTimeout(async () => {
      const result = await callApi<{ exams?: ExamToComplete[] }>("POST", `/api/documents/${review.id}/exams`, { memberId, documentType, documentDate });
      if (current) setExamCheck({ key: examsKey, exams: result.ok ? (result.data.exams ?? []) : null });
    }, 500);
    return () => { current = false; clearTimeout(timer); };
  }, [examsKey, review.id, memberId, documentType, documentDate]);

  async function save(targetId: string, acknowledge: boolean) {
    if (dateProblem) return setError(dateProblem);
    const empty = results.filter((r) => r.value_numeric === null && !(r.value_text ?? "").trim());
    if (empty.length > 0) {
      return setError(`${empty.map((r) => r.biomarker_name ?? r.analyte_name).join(", ")}: no value. Enter ${empty.length === 1 ? "it" : "them"} or press Remove, then save.`);
    }
    setSaving(true);
    setError(null);
    const ticked = targetId === memberId ? examsFound?.exams?.filter((e) => !notDone.includes(e.id)) : undefined;
    const idsOf = (kind: ExamToComplete["kind"]) => (ticked ?? []).filter((e) => e.kind === kind).map((e) => e.id);
    const result = await callApi<{ completed?: string[]; completionFailed?: boolean }>("POST", `/api/documents/${review.id}/confirm`, {
      memberId: targetId,
      acknowledgeIdentity: acknowledge,
      documentType,
      title: title.trim() || documentTypeInfo(documentType).label,
      documentDate: documentDate || null,
      provider: provider.trim() || null,
      results,
      doctorName: doctorName.trim() || null,
      specialty: specialty || null,
      requestedExams: isExamRequest ? cleanExams(exams) : [],
      // Left out when not checked (yet): the server then checks after saving.
      ...(ticked ? { completes: { examIds: idsOf("request"), reminderIds: idsOf("reminder") } } : {}),
    });
    if (result.ok && result.data.completionFailed) {
      window.alert("The document is saved, but not every exam it reports could be marked as done. Mark them under Exam Requests or Reminders.");
    }
    if (result.ok && nextDue && !isExamRequest) {
      const next = reminderFromDocument(documentType, title);
      const reminder = await callApi("POST", `/api/members/${targetId}/reminders`, {
        title: next.title.slice(0, 200), examType: next.exam_type, dueOn: nextDue, repeatMonths: nextRepeat ? Number(nextRepeat) : null, notes: null,
      });
      if (!reminder.ok) window.alert("The document is saved, but its next due date isn't. Set it under Reminders & Due Dates.");
    }
    if (result.ok) {
      // The button stays busy ("Saved") until the next screen replaces it.
      setSaved(true);
      const outOfRange = results.filter((r) => r.flag && r.flag !== "normal").length;
      return onSaved({ memberName: nameOf(targetId)?.display_name ?? "", title, outOfRange, completed: result.data.completed ?? [] });
    }
    setSaving(false);
    if (result.status === 409 && result.data.detail?.code === "identity_confirmation_required") {
      setError("Please confirm who this document belongs to before saving.");
    } else {
      setError(result.data.error ?? "The document could not be saved.");
    }
  }

  async function cancel() {
    if (!window.confirm("Remove this upload? The file will be deleted.")) return;
    await callApi("DELETE", `/api/documents/${review.id}`, { reason: "Cancelled during review" });
    onCancelled?.();
  }

  async function discardDuplicate() {
    const duplicate = review.duplicate;
    if (!duplicate || !window.confirm("Discard this copy? The other document is kept.")) return;
    setSaving(true);
    const result = await callApi("DELETE", `/api/documents/${review.id}`, {
      reason: `Duplicate of ${duplicate.label} (${duplicate.original_filename}, uploaded ${formatDate(duplicate.uploaded_at)})`.slice(0, 500),
    });
    setSaving(false);
    if (!result.ok) return setError(result.data.error ?? "The copy could not be removed.");
    onCancelled?.();
  }

  function updateResult(index: number, patch: Partial<ReviewResult>) {
    setResults((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  const printedName = identity?.extracted.patientName;
  const printedDob = identity?.extracted.dateOfBirth;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="mr-auto min-w-0 break-words text-ink-2">Check it against the original: <span className="text-ink">{review.original_filename}</span></span>
        <OriginalFileLinks documentId={review.id} className={buttonClass.secondary} />
      </div>

      {review.duplicate && (
        <div role="alert" className="rounded-xl border-2 border-warning bg-warning/10 p-4 text-sm text-ink">
          <p className="font-semibold">
            <span aria-hidden>⧉ </span>
            {review.duplicate.strength === "same_results" ? "This is a copy of a document already uploaded" : "This looks like a copy of a document already uploaded"}
          </p>
          <p className="mt-1 text-ink-2">
            {review.duplicate.message}{" "}
            {review.duplicate.strength === "same_results"
              ? "Same date, same person and the same results."
              : "Same date, person, type, provider and title."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={saving} className={buttonClass.primary} onClick={discardDuplicate}>Discard this copy</button>
            {review.duplicate.href && <a href={review.duplicate.href} className={buttonClass.secondary}>Open the other one</a>}
          </div>
        </div>
      )}

      {/* Identity */}
      {review.status === "failed" && (
        <div className="rounded-xl border border-warning bg-warning/10 p-4 text-sm text-ink">
          <strong>We couldn't read this document automatically.</strong> {review.processing_error} You can still file it by entering the details below.
        </div>
      )}

      {memberId && status === "match" ? (
        <div className="rounded-xl border border-good/40 bg-good/10 p-4">
          <p className="font-medium text-ink">Document appears to belong to {selected?.display_name}</p>
          <ul className="mt-2 space-y-1 text-sm">
            {describeCheck(check).map((line) => (
              <li key={line.text} className={line.ok ? "text-good-ink" : "text-ink-2"}>
                <span aria-hidden>{line.ok ? "✓ " : "• "}</span>{line.text}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div role="alert" className="rounded-xl border-2 border-serious bg-serious/10 p-4">
          <p className="font-semibold text-ink">
            <span aria-hidden>⚠ </span>
            {status === "mismatch" ? "Patient mismatch" : "We couldn't confirm who this document belongs to"}
          </p>
          <div className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <p className="text-ink-2">{memberId && !selectedMemberId && memberId === identity?.likely_member_id ? "Most likely" : "You selected"}</p>
              <p className="font-medium text-ink">{selected ? selected.legal_name ?? selected.display_name : "No one yet"}</p>
            </div>
            <div>
              <p className="text-ink-2">The document {printedName ? "appears to belong to" : "shows"}</p>
              <p className="font-medium text-ink">
                {printedName ?? "No patient name found"}
                {printedDob && <span className="text-ink-2"> · born {formatDate(printedDob)}</span>}
              </p>
            </div>
          </div>
          {check && (
            <ul className="mt-2 space-y-1 text-sm text-ink-2">
              {describeCheck(check).map((line) => <li key={line.text}><span aria-hidden>{line.ok ? "✓ " : "• "}</span>{line.text}</li>)}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {selected && (
              <button type="button" disabled={saving} className={buttonClass.secondary} onClick={() => save(selected.id, true)}>
                {saving && <Spinner />}Assign to {selected.display_name}
              </button>
            )}
            {suggested && (
              <button type="button" disabled={saving} className={buttonClass.primary} onClick={() => save(suggested.id, identity?.by_member[suggested.id]?.status !== "match")}>
                {saving && <Spinner />}Assign to {suggested.display_name}
              </button>
            )}
            <button type="button" className={buttonClass.secondary} onClick={cancel}>Cancel</button>
          </div>
          {!selected && !suggested && candidates.length > 1 && (
            <div className="mt-3">
              <p className="mb-2 text-sm font-medium text-ink">Who is this document for?</p>
              <div className="flex flex-wrap gap-2">
                {candidates.map((c) => (
                  <button key={c.id} type="button" className={buttonClass.secondary} onClick={() => { setMemberId(c.id); setAcknowledged(false); }}>
                    {c.display_name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {(selected || suggested) && candidates.length > 1 && (
            <label className="mt-3 flex items-center gap-2 text-sm text-ink">
              Someone else:
              <select value={memberId ?? ""} onChange={(e) => { setMemberId(e.target.value || null); setAcknowledged(false); }} className={`${inputClass} w-auto`}>
                <option value="">Choose…</option>
                {candidates.map((c) => <option key={c.id} value={c.id}>{c.display_name}</option>)}
              </select>
            </label>
          )}
          {selected && (
            <label className="mt-3 flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="mt-0.5" />
              I have checked this document and confirm it belongs to {selected.display_name}.
            </label>
          )}
        </div>
      )}

      {/* Details */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm">
          <span className="mb-1 block text-ink-2">Type</span>
          <select value={documentType} onChange={(e) => setDocumentType(e.target.value)} className={inputClass}>
            {DOCUMENT_TYPE_CODES.map((code) => <option key={code} value={code}>{DOCUMENT_TYPES[code].label}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-2">Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-2">Date on the document</span>
          <input type="date" required value={documentDate} onChange={(e) => setDocumentDate(e.target.value)} aria-invalid={Boolean(dateProblem)} className={inputClass} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-2">Laboratory / provider</span>
          <input value={provider} onChange={(e) => setProvider(e.target.value)} className={inputClass} />
        </label>
        <DoctorFields
          doctorName={doctorName}
          specialty={specialty}
          onChange={(patch) => {
            if (patch.doctorName !== undefined) setDoctorName(patch.doctorName);
            if (patch.specialty !== undefined) setSpecialty(patch.specialty);
          }}
        />
      </div>
      {dateProblem && <p role="alert" className="text-sm text-serious-ink">{dateProblem}</p>}
      <p className="text-sm text-ink-2">
        Will be filed as: <span className="text-ink">{[selected?.display_name ?? "…", ...filing].join(" → ")}</span>
      </p>
      {extraction?.summary && <p className="text-sm text-ink-2">{extraction.summary}</p>}

      {examsKey && <ExamsToComplete check={examsFound} person={selected?.display_name ?? ""} notDone={notDone} onChange={setNotDone} />}

      {isExamRequest ? (
        <>
          <ExamListEditor exams={exams} onChange={setExams} />
          <p className="text-sm text-ink-2">Once saved, you can set a due date for each exam under Exam Requests.</p>
        </>
      ) : (
        <fieldset className="rounded-xl border border-border p-3 text-sm">
          <legend className="px-1 font-medium text-ink">When is the next one due? <span className="font-normal text-ink-2">(optional)</span></legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <DueDateFields
              label="Next due on" dueOn={nextDue} repeat={nextRepeat}
              onChange={(patch) => {
                if (patch.dueOn !== undefined) setNextDue(patch.dueOn);
                if (patch.repeat !== undefined) setNextRepeat(patch.repeat);
              }}
            />
          </div>
        </fieldset>
      )}

      {/* Results */}
      {results.length > 0 && (
        <div>
          <p className="mb-2 text-sm text-ink">
            <strong>{results.length} results found.</strong> {results.length - needsReview} high confidence
            {needsReview > 0 && <>, <span className="text-serious-ink">{needsReview} need review</span></>}.
          </p>
          {/* Columns on wider screens; on phones each result stacks: name, value and unit, range, check. */}
          <div className="rounded-xl border border-border text-sm">
            <div className={`hidden gap-3 rounded-t-xl bg-surface-2 px-3 py-2 text-xs font-medium text-ink-2 sm:grid ${RESULT_ROW_COLUMNS}`}>
              <span>Test</span><span>Value</span><span>Unit</span><span>Reference</span><span>Check</span><span className="sr-only">Actions</span>
            </div>
            <ul className="divide-y divide-border">
              {results.map((r, i) => (
                <li key={i} className={`grid grid-cols-2 items-center gap-2 p-3 sm:gap-3 sm:px-3 sm:py-2 ${RESULT_ROW_COLUMNS} ${r.confidence === "needs_review" ? "bg-warning/10" : ""}`}>
                  <div className="col-span-2 min-w-0 sm:col-span-1">
                    <p className="text-ink">{r.biomarker_name ?? r.analyte_name}</p>
                    {r.biomarker_name && r.biomarker_name !== r.analyte_name && <p className="text-xs text-ink-2">{r.analyte_name}</p>}
                  </div>
                  <input
                    aria-label={`Value for ${r.analyte_name}`}
                    defaultValue={r.value_numeric ?? r.value_text ?? ""}
                    onBlur={(e) => {
                      const numeric = parseNumeric(e.target.value);
                      updateResult(i, { value_numeric: numeric, value_text: numeric === null ? e.target.value : null });
                    }}
                    className={`${inputClass} tabular`}
                  />
                  <input aria-label={`Unit for ${r.analyte_name}`} placeholder="Unit" defaultValue={r.unit ?? ""} onBlur={(e) => updateResult(i, { unit: e.target.value || null })} className={inputClass} />
                  <p className="col-span-2 text-ink-2 tabular sm:col-span-1">
                    <span className="text-xs sm:hidden">Reference </span>{formatRange(r.reference_low, r.reference_high, r.reference_text) || "—"}
                    {r.flag && r.flag !== "normal" && <span className="ml-2 text-serious-ink">{r.flag === "low" ? "▼ Low" : r.flag === "high" ? "▲ High" : "! Abnormal"}</span>}
                  </p>
                  <div>
                    {r.confidence === "needs_review" ? (
                      <button type="button" className="text-xs text-accent" onClick={() => updateResult(i, { confidence: "high" })}>Mark as checked</button>
                    ) : (
                      <span className="text-xs text-good-ink">✓ OK</span>
                    )}
                  </div>
                  <button type="button" className="justify-self-end text-xs text-ink-2 hover:text-critical-ink" onClick={() => setResults((rows) => rows.filter((_, j) => j !== i))}>Remove</button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Kept in view above the phone's tab bar: a long report has dozens of results above it. */}
      <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 -mx-2 space-y-2 rounded-xl border border-border bg-surface/95 p-2 backdrop-blur lg:bottom-2">
        {error && <p role="alert" className="text-sm text-critical-ink">{error}</p>}
        {!error && !memberId && <p className="text-sm text-ink-2">Choose who this document is for above, then save.</p>}
        {!error && memberId && status !== "match" && !acknowledged && <p className="text-sm text-ink-2">Tick the confirmation above to save it for {selected?.display_name}.</p>}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={saving || !memberId || Boolean(dateProblem) || (status !== "match" && !acknowledged)}
            className={buttonClass.primary}
            onClick={() => memberId && save(memberId, status !== "match")}
          >
            {saved ? "✓ Saved" : saving ? <><Spinner />Saving…</> : "Save & Organize"}
          </button>
          {status === "match" && <button type="button" className={buttonClass.secondary} onClick={cancel}>Remove upload</button>}
        </div>
      </div>
    </div>
  );
}

/** The exams still to do that this result reports, ticked: saving marks them done. */
function ExamsToComplete({ check, person, notDone, onChange }: {
  /** Null while checking. exams null: it couldn't be checked. */
  check: { exams: ExamToComplete[] | null } | null;
  person: string;
  notDone: string[];
  onChange: (ids: string[]) => void;
}) {
  if (!check) {
    return <p role="status" className="flex items-center gap-2 text-sm text-ink-2"><span className="text-accent"><Spinner /></span>Checking {person}'s exams to do…</p>;
  }
  if (!check.exams) return <p role="status" className="text-sm text-ink-2">{person}'s exams to do couldn't be checked now. They are checked again after you save.</p>;
  if (check.exams.length === 0) return <p role="status" className="text-sm text-ink-2">None of {person}'s exams to do matches this result.</p>;
  return (
    <fieldset className="rounded-xl border border-good/40 bg-good/10 p-3 text-sm">
      <legend className="px-1 font-medium text-ink">Exams this result completes</legend>
      <p className="text-ink-2">These were still to do for {person}. Saving marks them as done; untick any that this isn't the result of.</p>
      <ul className="mt-2 space-y-1">
        {check.exams.map((e) => (
          <li key={e.id}>
            <label className="tap flex items-start gap-2">
              <input
                type="checkbox" className="mt-0.5" checked={!notDone.includes(e.id)}
                onChange={(event) => onChange(event.target.checked ? notDone.filter((id) => id !== e.id) : [...notDone, e.id])}
              />
              <span className="min-w-0 break-words text-ink">{e.name} <span className="text-ink-2">· {e.detail}</span></span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
