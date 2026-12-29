// Shapes shared by the upload/review API and the review screen (no server
// imports, so client components can use them).

import type { IdentityAssessment } from "@/lib/domain/identity";

export interface ReviewResult {
  analyte_name: string;
  biomarker_id: string | null;
  biomarker_code: string | null;
  biomarker_name: string | null;
  value_numeric: number | null;
  value_text: string | null;
  unit: string | null;
  reference_low: number | null;
  reference_high: number | null;
  reference_text: string | null;
  flag: "low" | "normal" | "high" | "abnormal" | null;
  confidence: "high" | "needs_review";
  result_date: string | null;
}

export interface ReviewRequestedExam {
  /** Set for an exam already saved, so editing the list keeps its progress. */
  id?: string;
  exam_name: string;
  exam_type: string;
  body_site: string | null;
}

export interface StoredExtraction {
  model: string;
  extracted_at: string;
  is_health_document: boolean;
  summary: string;
  patient_name: string | null;
  patient_date_of_birth: string | null;
  results: ReviewResult[];
  // Absent on documents read before exam requests were added.
  doctor_name?: string | null;
  specialty?: string | null;
  requested_exams?: ReviewRequestedExam[];
}

export interface ReviewCandidate {
  id: string;
  display_name: string;
  legal_name: string | null;
}

export interface DocumentReview {
  id: string;
  status: "processing" | "ready_for_review" | "filed" | "failed";
  original_filename: string;
  member_id: string | null;
  document_type: string | null;
  title: string | null;
  document_date: string | null;
  provider: string | null;
  processing_error: string | null;
  extraction: StoredExtraction | null;
  identity: IdentityAssessment | null;
  candidates: ReviewCandidate[];
  /** Another document the viewer can read that holds the same report. */
  duplicate?: DuplicateNotice | null;
}

export interface DuplicateNotice {
  id: string;
  /** same_results: same date, person and results. same_details: same date, person, type, provider and title. same_document: the files were compared. */
  strength: "same_results" | "same_details" | "same_document";
  status: string;
  label: string;
  original_filename: string;
  uploaded_at: string;
  message: string;
  /** Link to the other document, when the viewer has a page for it. */
  href: string | null;
}

/** An exam still to do that a result being reviewed seems to report: saving the result marks it done. */
export interface ExamToComplete {
  kind: "request" | "reminder";
  /** What it goes by in a list. */
  id: string;
  /** What is marked done: one reminder or exam, or all the open lab tests of a prescription. */
  ids: string[];
  name: string;
  /** "Requested 3 Nov 2026 by Dr. Costa", "Reminder due 3 Jan 2027, every 6 months". */
  detail: string;
  /** Tests of the prescription that the result doesn't report. */
  missing: string[];
  /** False: probably its result, so it is offered unticked. */
  sure: boolean;
}

/** "Not found in this report: TSH, Ferritina" */
export function describeMissing(missing: string[]): string | null {
  if (missing.length === 0) return null;
  const more = missing.length > 8 ? ` and ${missing.length - 8} more` : "";
  return `Not found in this report: ${missing.slice(0, 8).join(", ")}${more}`;
}

/** A result already in the records for an exam on the request under review. */
export interface ExamResultOnFile {
  /** Positions in the list of requested exams sent: one, or all its lab tests. */
  exams: number[];
  /** Lab tests on the request that the result doesn't report. */
  missing: string[];
  document_id: string;
  document_title: string;
  document_date: string;
  /** False: probably its result, so it is offered unticked. */
  sure: boolean;
}

/** An exam to do that a filed document may already report: the person is asked. */
export interface PossiblyDone extends Omit<ExamToComplete, "sure"> {
  document_id: string;
  document_title: string;
  document_date: string;
}

/** What processing returns when the upload was the same report as an earlier one and was removed. */
export interface DiscardedDuplicate {
  discarded: true;
  duplicate: DuplicateNotice;
  message: string;
}

/**
 * Reading starts right after the upload and is cut off after 5 minutes: an
 * unread document older than that isn't being read, it has to be started.
 */
export function isBeingRead(doc: { status: string; created_at: string }, now = Date.now()): boolean {
  return doc.status === "processing" && now - Date.parse(doc.created_at) < 5 * 60_000;
}

/** A file about to be uploaded that is already in the records. */
export interface KnownFile {
  hash: string;
  message: string;
  href: string | null;
}

export interface CopyItem {
  id: string;
  title: string;
  member: string | null;
  documentDate: string | null;
  provider: string | null;
  filename: string;
  uploadedAt: string;
  filed: boolean;
}

/** A document that is in the records more than once: the one to keep, and its copies. */
export interface CopyGroup {
  keep: CopyItem;
  copies: (CopyItem & { certain: boolean; reason: string })[];
}

export interface CopyScan {
  groups: CopyGroup[];
  checked: number;
  /** Pairs left for the next check. */
  notCompared: number;
  /** Pairs of documents ("id,id") already compared and not found to be copies; the next check skips them. */
  compared: Record<string, "different" | "unsure">;
}
