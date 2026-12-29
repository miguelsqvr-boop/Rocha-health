"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { describeMissing, type DocumentReview, type ExamResultOnFile, type ExamToComplete, type ReviewRequestedExam, type ReviewResult } from "@/lib/documents/review";
import { examItemName } from "@/lib/domain/exams";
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
  // Optional: when the next one is due, or for an exam request, its exams.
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

  // Which exams to do this result reports, or which exams of this request
  // already have a result in the records, for the details as they stand.
  const requested = isExamRequest ? cleanExams(exams) : [];
  const requestedKey = JSON.stringify(requested);
  const examsKey = memberId && !dateProblem && (!isExamRequest || requested.length > 0) ? [review.id, memberId, documentType, documentDate, requestedKey].join("|") : null;
  const [examCheck, setExamCheck] = useState<{ key: string; exams: ExamToComplete[] | null; onFile: ExamResultOnFile[] } | null>(null);
  // Boxes ticked or unticked by hand; the others are ticked when it is sure.
  const [doneChoices, setDoneChoices] = useState<Record<string, boolean>>({});
  // Only context for the check: changing it doesn't start another one.
  const doctorRef = useRef(doctorName);
  useEffect(() => { doctorRef.current = doctorName; }, [doctorName]);
  const isDone = (key: string, sure: boolean) => doneChoices[key] ?? sure;
  const onFileKey = (e: ExamResultOnFile) => `${JSON.stringify(e.exams.map((i) => requested[i]))}|${e.document_id}`;
  const examsFound = examCheck?.key === examsKey ? examCheck : null;
  useEffect(() => {
    if (!examsKey) return;
    let current = true;
    // Waits for a date or name being typed.
    const timer = setTimeout(async () => {
      const result = await callApi<{ exams?: ExamToComplete[]; onFile?: ExamResultOnFile[] }>("POST", `/api/documents/${review.id}/exams`, {
        memberId, documentType, documentDate, requestedExams: JSON.parse(requestedKey), doctorName: doctorRef.current.trim() || null,
      });
      if (current) setExamCheck({ key: examsKey, exams: result.ok ? (result.data.exams ?? []) : null, onFile: result.data.onFile ?? [] });
    }, isExamRequest ? 1000 : 500);
    return () => { current = false; clearTimeout(timer); };
  }, [examsKey, review.id, memberId, documentType, documentDate, requestedKey, isExamRequest]);

  async function save(targetId: string, acknowledge: boolean) {
    if (dateProblem) return setError(dateProblem);
    const empty = results.filter((r) => r.value_numeric === null && !(r.value_text ?? "").trim());
    if (empty.length > 0) {
      return setError(`${empty.map((r) => r.biomarker_name ?? r.analyte_name).join(", ")}: no value. Enter ${empty.length === 1 ? "it" : "them"} or press Remove, then save.`);
    }
    setSaving(true);
    setError(null);
    const checked = targetId === memberId && examsFound?.exams ? examsFound : null;
    const ticked = checked?.exams?.filter((e) => isDone(e.id, e.sure));
    const idsOf = (kind: ExamToComplete["kind"]) => (ticked ?? []).filter((e) => e.kind === kind).flatMap((e) => e.ids);
    const doneOnRequest = (checked?.onFile ?? []).filter((e) => isDone(onFileKey(e), e.sure)).flatMap((e) => e.exams.map((exam) => ({ exam, documentId: e.document_id })));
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
      requestedExams: requested,
      // Left out when not checked (yet): the server then checks after saving.
      ...(checked && isExamRequest ? {
        alreadyDone: doneOnRequest,
        // Several lab tests together are never marked done without asking, so there is nothing to record.
        keepExams: checked.onFile.filter((e) => e.sure && e.exams.length === 1 && !isDone(onFileKey(e), e.sure)).flatMap((e) => e.exams),
      } : {}),
      ...(ticked && !isExamRequest ? {
        completes: { examIds: idsOf("request"), reminderIds: idsOf("reminder") },
        keepExamIds: (checked?.exams ?? []).filter((e) => e.kind === "request" && e.sure && e.ids.length === 1 && !isDone(e.id, e.sure)).flatMap((e) => e.ids),
      } : {}),
    });
    if (result.ok && result.data.completionFailed) {
      window.alert("The document is saved, but not every exam could be marked as done. Mark them under Exam Requests or Reminders.");
    }
    // One date for the whole request, unless all its exams turned out done.
    if (result.ok && nextDue && isExamRequest && doneOnRequest.length < requested.length) {
      const due = await callApi("PUT", `/api/documents/${review.id}/due-date`, { dueOn: nextDue });
      if (!due.ok) window.alert("The request is saved, but its due date isn't. Set it under Exam Requests.");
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

      {examsKey && !isExamRequest && (
        <ExamsToComplete
          state={!examsFound ? "checking" : examsFound.exams ? "checked" : "failed"}
          title="Exams this result completes"
          checking={`Checking ${selected?.display_name ?? ""}'s exams to do…`}
          failed={`${selected?.display_name ?? ""}'s exams to do couldn't be checked now. They are checked again after you save.`}
          none={`None of ${selected?.display_name ?? ""}'s exams to do matches this result.`}
          explanation={`These were still to do for ${selected?.display_name ?? ""}. Saving marks the ticked ones as done; untick any that this isn't the result of.`}
          rows={(examsFound?.exams ?? []).map((e) => ({ key: e.id, name: e.name, detail: e.detail, unsure: e.sure ? undefined : (e.missing.length > 0 ? `${describeMissing(e.missing)}. Tick it if this is its result` : "Possibly this exam: tick it if it is"), ticked: isDone(e.id, e.sure) }))}
          onChange={(key, ticked) => setDoneChoices((c) => ({ ...c, [key]: ticked }))}
        />
      )}

      {isExamRequest ? (
        <>
          <ExamListEditor exams={exams} onChange={setExams} />
          {examsKey && (
            <ExamsToComplete
              state={!examsFound ? "checking" : examsFound.exams ? "checked" : "failed"}
              title="Already done?"
              checking={`Checking whether ${selected?.display_name ?? ""} has already done any of these exams…`}
              failed="These exams couldn't be checked against the results in the records now. They are checked again after you save."
              none={`No result for these exams is in ${selected?.display_name ?? ""}'s records yet. They will be listed as to do.`}
              explanation="A result for these exams seems to be in the records already. The ticked ones are saved as done, not as to do; untick any that still has to be done."
              rows={(examsFound?.onFile ?? []).map((e) => ({
                key: onFileKey(e), name: examItemName(e.exams.flatMap((i) => requested[i] ?? [])), ticked: isDone(onFileKey(e), e.sure),
                unsure: e.sure ? undefined : e.document_date < documentDate ? "Done before this request: tick it if it doesn't have to be repeated" : e.missing.length > 0 ? `${describeMissing(e.missing)}. Tick it if nothing is left to do` : "Possibly the same exam: tick it if it is",
                detail: `${e.document_title}, ${formatDate(e.document_date)}`, href: `/api/documents/${e.document_id}/file`,
              }))}
              onChange={(key, ticked) => setDoneChoices((c) => ({ ...c, [key]: ticked }))}
            />
          )}
          <fieldset className="rounded-xl border border-border p-3 text-sm">
            <legend className="px-1 font-medium text-ink">When are these exams due? <span className="font-normal text-ink-2">(optional)</span></legend>
            <DueDateFields label="One date for the whole request" dueOn={nextDue} onChange={(patch) => setNextDue(patch.dueOn ?? "")} />
          </fieldset>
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

/** Exams to mark done on saving: sure ones ticked, possible ones left for the uploader to tick. */
function ExamsToComplete(props: {
  state: "checking" | "failed" | "checked";
  title: string;
  checking: string;
  failed: string;
  none: string;
  explanation: string;
  rows: { key: string; name: string; detail: string; href?: string; unsure?: string; ticked: boolean }[];
  onChange: (key: string, ticked: boolean) => void;
}) {
  if (props.state === "checking") {
    return <p role="status" className="flex items-center gap-2 text-sm text-ink-2"><span className="text-accent"><Spinner /></span>{props.checking}</p>;
  }
  if (props.state === "failed") return <p role="status" className="text-sm text-ink-2">{props.failed}</p>;
  if (props.rows.length === 0) return <p role="status" className="text-sm text-ink-2">{props.none}</p>;
  return (
    <fieldset className="rounded-xl border border-good/40 bg-good/10 p-3 text-sm">
      <legend className="px-1 font-medium text-ink">{props.title}</legend>
      <p className="text-ink-2">{props.explanation}</p>
      <ul className="mt-2 space-y-1">
        {props.rows.map((row) => (
          <li key={row.key} className="flex flex-wrap items-start gap-x-2">
            <label className="tap flex min-w-0 items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={row.ticked} onChange={(event) => props.onChange(row.key, event.target.checked)} />
              <span className="min-w-0 break-words text-ink">
                {row.name} <span className="text-ink-2">· {row.detail}{row.unsure && ` · ${row.unsure}`}</span>
              </span>
            </label>
            {row.href && <a href={row.href} target="_blank" rel="noreferrer" className="tap text-accent">View</a>}
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
