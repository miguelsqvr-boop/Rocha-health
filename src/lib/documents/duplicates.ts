// Finds a document the family already has that holds the same report as a new
// upload. The upload check refuses byte-identical files; this catches the same
// report saved again as a different file (downloaded twice from a lab portal,
// "Report 2.pdf", a photo of a printed PDF), by comparing what was read from it.
//
// Only documents the uploader can already read are compared (the caller
// queries them through RLS), so a match never reveals anyone else's records.

import { compareNames } from "@/lib/domain/identity";

export interface DuplicateResult {
  analyte_name: string;
  biomarker_code?: string | null;
  value_numeric: number | null;
  value_text: string | null;
}

export interface DuplicateSnapshot {
  document_date: string | null;
  document_type: string | null;
  title: string | null;
  provider: string | null;
  patient_name: string | null;
  results: DuplicateResult[];
}

export interface DuplicateCandidate extends DuplicateSnapshot {
  id: string;
  status: string;
  member_id: string | null;
  original_filename: string;
  created_at: string;
}

/**
 * same_results: the same person's results, value for value, on the same date:
 * the same report, safe to discard automatically.
 * same_details: no results to compare, but the same date, type, provider and
 * title: very likely a copy; a person decides.
 * same_document: Claude compared the two files and found one document.
 */
export type DuplicateStrength = "same_results" | "same_details" | "same_document";

export interface DuplicateMatch<C extends DuplicateCandidate = DuplicateCandidate> {
  candidate: C;
  strength: DuplicateStrength;
}

/** At least this many results on each side before results are compared. */
const MIN_RESULTS = 3;
/** Share of results (of the larger document) that must agree exactly. */
const MIN_AGREEMENT = 0.8;

function plain(text: string | null | undefined): string {
  return (text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9%<>.,]+/g, " ")
    .trim();
}

function resultKey(r: DuplicateResult): string | null {
  const value = r.value_numeric !== null && r.value_numeric !== undefined
    ? String(Number(r.value_numeric))
    : plain(r.value_text).replace(/\s/g, "").replace(",", ".");
  if (!value) return null;
  // The analyte as printed: the same file read twice gives the same names,
  // and two lines for one test (% and absolute) stay apart.
  return `${plain(r.analyte_name)}=${value}`;
}

function resultKeys(results: DuplicateResult[]): string[] {
  return results.map(resultKey).filter((k): k is string => k !== null);
}

/** Share of results the two documents have in common (0–1), counting repeats. */
export function resultAgreement(a: DuplicateResult[], b: DuplicateResult[]): number {
  const left = resultKeys(a);
  const right = resultKeys(b);
  if (left.length < MIN_RESULTS || right.length < MIN_RESULTS) return 0;
  const pool = new Map<string, number>();
  for (const key of right) pool.set(key, (pool.get(key) ?? 0) + 1);
  let shared = 0;
  for (const key of left) {
    const remaining = pool.get(key) ?? 0;
    if (remaining > 0) {
      shared += 1;
      pool.set(key, remaining - 1);
    }
  }
  return shared / Math.max(left.length, right.length);
}

/** Two printed names that clearly belong to different people. */
function differentPeople(a: string | null, b: string | null): boolean {
  if (!a?.trim() || !b?.trim()) return false;
  return compareNames(a, b) === "none" && compareNames(b, a) === "none";
}

export function duplicateStrength(doc: DuplicateSnapshot, other: DuplicateSnapshot): DuplicateStrength | null {
  if (!doc.document_date || doc.document_date !== other.document_date) return null;
  if (differentPeople(doc.patient_name, other.patient_name)) return null;

  if (resultAgreement(doc.results, other.results) >= MIN_AGREEMENT) return "same_results";

  // Without results to compare (letters, prescriptions, imaging reports),
  // everything printed on the cover has to agree, including the patient.
  const fewResults = resultKeys(doc.results).length < MIN_RESULTS && resultKeys(other.results).length < MIN_RESULTS;
  if (
    fewResults &&
    doc.patient_name?.trim() && other.patient_name?.trim() && !differentPeople(doc.patient_name, other.patient_name) &&
    plain(doc.document_type) === plain(other.document_type) &&
    plain(doc.provider) === plain(other.provider) &&
    plain(doc.title) === plain(other.title)
  ) {
    return "same_details";
  }
  return null;
}

/** Two readings of one document can pick different dates: the exam's, the report's or the printout's. */
export const MAX_DAYS_APART = 45;

/**
 * Without results that settle it, whether two documents are worth comparing
 * file against file: nothing says they are different people, the dates are
 * equal, close or missing, and the type agrees (or, on the same date, the
 * title or provider). With results, only when those agree but the dates don't.
 */
export function mayBeCopy(doc: DuplicateSnapshot, other: DuplicateSnapshot): boolean {
  const sameDate = Boolean(doc.document_date) && doc.document_date === other.document_date;
  if (doc.document_date && other.document_date) {
    const days = Math.abs(Date.parse(doc.document_date) - Date.parse(other.document_date)) / 86_400_000;
    if (days > MAX_DAYS_APART) return false;
  }
  if (differentPeople(doc.patient_name, other.patient_name)) return false;
  if (resultKeys(doc.results).length >= MIN_RESULTS || resultKeys(other.results).length >= MIN_RESULTS) {
    return !sameDate && resultAgreement(doc.results, other.results) >= MIN_AGREEMENT;
  }
  const same = (a: string | null, b: string | null) => plain(a) !== "" && plain(a) === plain(b);
  return same(doc.document_type, other.document_type) || (sameDate && (same(doc.title, other.title) || same(doc.provider, other.provider)));
}

/**
 * Of two copies, whether the one just read is the one to remove: a filed
 * document always stays, and of two waiting ones the first read stays. Both
 * uploads of one batch come to the same answer, so exactly one goes.
 */
export function justReadGoes(doc: { id: string; readAt: string }, other: { id: string; status: string; readAt: string | null }): boolean {
  if (other.status === "filed" || !other.readAt) return true;
  return other.readAt < doc.readAt || (other.readAt === doc.readAt && other.id < doc.id);
}

export interface FiledCandidate extends DuplicateCandidate {
  /** Exams whose result this document is. */
  links: number;
  /** For an exam request: its exams already booked or done. */
  progress: number;
}

export interface CopyVerdict {
  /** Safe to delete without looking; otherwise a person should check. */
  certain: boolean;
  reason: string;
}

/**
 * Groups of documents that repeat one another, and the one to keep: filed
 * before waiting, then the one with most recorded about it, then the oldest.
 */
export function groupCopies<D extends FiledCandidate>(
  docs: D[], compare: (keep: D, copy: D) => CopyVerdict | null,
): { keep: D; copies: ({ doc: D } & CopyVerdict)[] }[] {
  const best = [...docs].sort((a, b) =>
    Number(b.status === "filed") - Number(a.status === "filed") ||
    b.progress - a.progress || b.links - a.links || b.results.length - a.results.length ||
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const groups: { keep: D; copies: ({ doc: D } & CopyVerdict)[] }[] = [];
  for (const doc of best) {
    const found = groups.map((group) => ({ group, verdict: compare(group.keep, doc) })).filter((f) => f.verdict !== null);
    const match = found.find((f) => f.verdict!.certain) ?? found[0];
    if (match) match.group.copies.push({ doc, ...match.verdict! });
    else groups.push({ keep: doc, copies: [] });
  }
  return groups.filter((g) => g.copies.length > 0);
}

/**
 * The best match among the candidates: same results before same details, and
 * among equals a filed document before one waiting for review, then the oldest.
 */
export function findDuplicate<C extends DuplicateCandidate>(doc: DuplicateSnapshot, candidates: C[]): DuplicateMatch<C> | null {
  const rank = (m: DuplicateMatch<C>) => [m.strength === "same_results" ? 0 : 1, m.candidate.status === "filed" ? 0 : 1, m.candidate.created_at] as const;
  let best: DuplicateMatch<C> | null = null;
  for (const candidate of candidates) {
    const strength = duplicateStrength(doc, candidate);
    if (!strength) continue;
    const match = { candidate, strength };
    if (!best) {
      best = match;
      continue;
    }
    const [a, b] = [rank(match), rank(best)];
    if (a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))) best = match;
  }
  return best;
}
