import "server-only";
import { ApiError, throwIfDbError } from "@/lib/api";
import type { ServerSupabase } from "@/lib/supabase/server";
import type { Viewer } from "@/lib/auth/viewer";
import { compareDocuments } from "@/lib/ai/compare-documents";
import { extractDocument, ExtractionError, EXTRACTION_MODEL } from "@/lib/ai/extract";
import { assessIdentity, type ExtractedIdentity, type IdentityAssessment } from "@/lib/domain/identity";
import { buildBiomarkerIndex, computeFlag, effectiveRange, parseNumeric, resultConfidence } from "@/lib/domain/biomarkers";
import { categoryForType, documentTypeInfo, isDocumentType } from "@/lib/domain/taxonomy";
import { isExamType, isSpecialty } from "@/lib/domain/exams";
import { listBiomarkers, listMembers } from "@/lib/data/queries";
import { DOCUMENT_COLUMNS, type DocumentRow, type MemberRow } from "@/lib/data/types";
import { formatDate } from "@/lib/format";
import type { DiscardedDuplicate, DocumentReview, DuplicateNotice, KnownFile, ReviewResult, StoredExtraction } from "./review";
import { findDuplicate, justReadGoes, MAX_DAYS_APART, mayBeCopy, type DuplicateCandidate, type DuplicateMatch, type DuplicateResult, type DuplicateSnapshot } from "./duplicates";

import { readFile } from "./find-copies";
import { BUCKET, sha256Hex } from "./file-types";
import { MAX_REFERENCE_TEXT, MAX_UNIT, MAX_VALUE_TEXT } from "./inputs";

export { BUCKET };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isoOrNull(value: string | null | undefined): string | null {
  return value && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
}

/**
 * Who this uploader may file documents for. Read through RLS: the Super Admin
 * gets the family, a member gets only themselves.
 */
async function fileableMembers(supabase: ServerSupabase, viewer: Viewer): Promise<MemberRow[]> {
  const members = await listMembers(supabase);
  return viewer.isSuperAdmin ? members.filter((m) => m.status !== "deactivated") : members.filter((m) => m.id === viewer.member?.id);
}

/** Who a document's printed name and date of birth point to, by today's name rules and profiles. */
export function identityFor(extracted: ExtractedIdentity, members: MemberRow[]): IdentityAssessment {
  return assessIdentity(
    extracted,
    members.map((m) => ({
      id: m.id,
      displayName: m.display_name,
      legalName: m.legal_name,
      aliases: m.name_aliases ?? [],
      dateOfBirth: m.date_of_birth,
    })),
  );
}

/**
 * The identity check of a document waiting for review, made again from what
 * was read, so a new name rule or a corrected profile counts without reading
 * the file again. Null when the document hasn't been read.
 */
function pendingIdentity(doc: LoadedDocument, members: MemberRow[]): IdentityAssessment | null {
  if (doc.status !== "ready_for_review" || !doc.extraction) return doc.identity_assessment;
  return identityFor({ patientName: doc.extraction.patient_name, dateOfBirth: doc.extraction.patient_date_of_birth }, members);
}

/**
 * Stores the current identity check before a document is filed: the database
 * decides from the stored one whether a person has to confirm the owner.
 */
export async function refreshIdentity(supabase: ServerSupabase, viewer: Viewer, documentId: string): Promise<void> {
  const [doc, members] = await Promise.all([loadDocument(supabase, documentId), fileableMembers(supabase, viewer)]);
  if (doc.status !== "ready_for_review" || !doc.extraction) return;
  const identity = pendingIdentity(doc, members)!;
  const statuses = (a: IdentityAssessment | null) =>
    JSON.stringify(Object.entries(a?.by_member ?? {}).map(([id, check]) => `${id}:${check.status}`).sort());
  if (statuses(identity) === statuses(doc.identity_assessment)) return;
  const { error } = await supabase.rpc("record_document_extraction", {
    p_document_id: doc.id,
    p_extraction: doc.extraction,
    p_identity_assessment: identity,
    p_document_type: doc.document_type,
    p_title: doc.title,
    p_document_date: doc.document_date,
    p_provider: doc.provider,
    p_category: doc.category,
    p_patient_name: doc.extracted_patient_name,
    p_patient_date_of_birth: doc.extracted_date_of_birth,
  });
  throwIfDbError(error);
}

export async function loadDocument(supabase: ServerSupabase, documentId: string) {
  const { data, error } = await supabase
    .from("documents")
    .select(`${DOCUMENT_COLUMNS}, extraction, identity_assessment, content_hash`)
    .eq("id", documentId)
    .maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, "Document not found.");
  return data as DocumentRow & {
    extraction: StoredExtraction | null;
    identity_assessment: IdentityAssessment | null;
    content_hash: string | null;
  };
}

type LoadedDocument = Awaited<ReturnType<typeof loadDocument>>;

function snapshotOf(doc: LoadedDocument): DuplicateSnapshot {
  return {
    document_date: doc.document_date,
    document_type: doc.document_type,
    title: doc.title,
    provider: doc.provider,
    patient_name: doc.extracted_patient_name ?? doc.extraction?.patient_name ?? null,
    results: doc.extraction?.results ?? [],
  };
}

interface PossibleCopy extends DuplicateCandidate {
  storage_path: string;
  mime_type: string;
  readAt: string | null;
}

/**
 * Another live document with the same report as this one, among those the
 * viewer can read (RLS). Compared on what was read from each file: same date,
 * same person, and the same results (or, without results, the same details).
 */
async function findDuplicateOf(supabase: ServerSupabase, doc: LoadedDocument): Promise<DuplicateMatch | null> {
  return findDuplicate(snapshotOf(doc), await nearbyDocuments(supabase, doc, 0));
}

/**
 * The same right after a reading, and more thoroughly: when there are no
 * results to settle it, Claude compares the new file with the documents it
 * could be a copy of. A match means this one goes.
 */
async function findCopyOf(supabase: ServerSupabase, doc: LoadedDocument, bytes: Uint8Array): Promise<DuplicateMatch | null> {
  const others = await nearbyDocuments(supabase, doc, MAX_DAYS_APART);
  const snapshot = snapshotOf(doc);
  const goes = (other: PossibleCopy) => justReadGoes({ id: doc.id, readAt: doc.extraction?.extracted_at ?? new Date().toISOString() }, other);
  const match = findDuplicate(snapshot, others.filter(goes));
  if (match?.strength === "same_results") return match;
  const likeliest = (c: PossibleCopy) => Number(c.id === match?.candidate.id) * 8 + Number(c.document_date === doc.document_date) * 4 + Number(c.document_type === doc.document_type) * 2 + Number(c.status === "filed");
  const possible = others.filter((c) => goes(c) && mayBeCopy(snapshot, c)).sort((a, b) => likeliest(b) - likeliest(a)).slice(0, 4);
  const verdicts = await Promise.all(possible.map(async (candidate) => {
    const file = await readFile(supabase, candidate.storage_path);
    return { candidate, verdict: file ? await compareDocuments({ bytes, mimeType: doc.mime_type }, { bytes: file, mimeType: candidate.mime_type }) : "unsure" };
  }));
  const same = verdicts.find((v) => v.verdict === "same");
  if (same) return { candidate: same.candidate, strength: "same_document" };
  // Details agree but the files couldn't be compared: the review says so.
  return verdicts.some((v) => v.candidate.id === match?.candidate.id && v.verdict === "different") ? null : match;
}

/** Other live documents dated up to so many days before or after this one. */
async function nearbyDocuments(supabase: ServerSupabase, doc: LoadedDocument, days: number): Promise<PossibleCopy[]> {
  if (!doc.document_date) return [];
  const date = doc.document_date;
  const shifted = (by: number) => new Date(Date.parse(date) + by * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("documents")
    .select("id, status, member_id, original_filename, created_at, document_date, document_type, title, provider, extracted_patient_name, extraction, storage_path, mime_type")
    .gte("document_date", shifted(-days))
    .lte("document_date", shifted(days))
    .neq("id", doc.id)
    .is("deleted_at", null)
    .limit(200);
  throwIfDbError(error);
  const rows = (data ?? []) as {
    id: string; status: string; member_id: string | null; original_filename: string; created_at: string;
    document_date: string | null; document_type: string | null; title: string | null; provider: string | null;
    extracted_patient_name: string | null; extraction: StoredExtraction | null; storage_path: string; mime_type: string;
  }[];
  if (rows.length === 0) return [];

  // Documents filed without a reading (details entered by hand): compare
  // against the results that were filed.
  const unread = rows.filter((r) => r.status === "filed" && !r.extraction?.results?.length).map((r) => r.id);
  const filedResults = new Map<string, DuplicateResult[]>();
  if (unread.length > 0) {
    const { data: results, error: resultsError } = await supabase
      .from("health_results")
      .select("source_document_id, analyte_name, value_numeric, value_text")
      .in("source_document_id", unread);
    throwIfDbError(resultsError);
    for (const r of results ?? []) {
      const list = filedResults.get(r.source_document_id) ?? [];
      list.push({ analyte_name: r.analyte_name, value_numeric: r.value_numeric === null ? null : Number(r.value_numeric), value_text: r.value_text });
      filedResults.set(r.source_document_id, list);
    }
  }

  return rows.map((r) => ({
    id: r.id,
    storage_path: r.storage_path,
    mime_type: r.mime_type,
    readAt: r.extraction?.extracted_at ?? null,
    status: r.status,
    member_id: r.member_id,
    original_filename: r.original_filename,
    created_at: r.created_at,
    document_date: r.document_date,
    document_type: r.document_type,
    title: r.title,
    provider: r.provider,
    patient_name: r.extracted_patient_name ?? r.extraction?.patient_name ?? null,
    results: r.extraction?.results?.length ? r.extraction.results : (filedResults.get(r.id) ?? []),
  }));
}

/** Where a document that is already in the records can be found. */
function describeExisting(
  other: Pick<DuplicateCandidate, "id" | "status" | "member_id" | "original_filename" | "created_at" | "document_date" | "document_type" | "title">,
  viewer: Viewer, members: MemberRow[],
) {
  const name = members.find((m) => m.id === other.member_id)?.display_name;
  const label = [other.title ?? documentTypeInfo(other.document_type).label, name, formatDate(other.document_date)].filter(Boolean).join(" — ");
  const message = other.status === "filed"
    ? `Already in the records: ${label} (uploaded ${formatDate(other.created_at)}).`
    : `Already uploaded on ${formatDate(other.created_at)} (${other.original_filename}) and waiting for review in Documents.`;
  return { label, message, href: viewer.isSuperAdmin ? `/admin/documents/${other.id}` : null };
}

async function duplicateNotice(supabase: ServerSupabase, viewer: Viewer, match: DuplicateMatch): Promise<DuplicateNotice> {
  const other = match.candidate;
  return {
    id: other.id,
    strength: match.strength,
    status: other.status,
    original_filename: other.original_filename,
    uploaded_at: other.created_at,
    ...describeExisting(other, viewer, await listMembers(supabase)),
  };
}

/** Which files, by their fingerprint, the viewer can already see in the records. */
export async function knownFiles(supabase: ServerSupabase, viewer: Viewer, hashes: string[]): Promise<KnownFile[]> {
  const { data, error } = await supabase
    .from("documents")
    .select("id, status, member_id, original_filename, created_at, document_date, document_type, title, content_hash")
    .in("content_hash", hashes)
    .is("deleted_at", null);
  throwIfDbError(error);
  if (!data?.length) return [];
  const members = await listMembers(supabase);
  return data.map((d) => {
    const { message, href } = describeExisting(d, viewer, members);
    return { hash: d.content_hash as string, message, href };
  });
}

/** `doc` as loadDocument returned it; `known` when its duplicate was already looked for. */
export async function documentReview(supabase: ServerSupabase, viewer: Viewer, doc: LoadedDocument, known?: { duplicate: DuplicateMatch | null }): Promise<DocumentReview> {
  const [candidates, duplicate] = await Promise.all([
    fileableMembers(supabase, viewer),
    known ? known.duplicate : doc.status === "filed" ? null : findDuplicateOf(supabase, doc),
  ]);
  return {
    id: doc.id,
    status: doc.status,
    original_filename: doc.original_filename,
    member_id: doc.member_id,
    document_type: doc.document_type,
    title: doc.title,
    document_date: doc.document_date,
    provider: doc.provider,
    processing_error: doc.processing_error,
    extraction: doc.extraction,
    identity: pendingIdentity(doc, candidates),
    candidates: candidates.map((m) => ({ id: m.id, display_name: m.display_name, legal_name: m.legal_name })),
    duplicate: duplicate ? await duplicateNotice(supabase, viewer, duplicate) : null,
  };
}

/**
 * A new reading that is the same report as another document (the same
 * results, or the same document when the files were compared) is removed
 * (audited, like any deletion) and the uploader is told where the original
 * is. Weaker matches are only shown.
 */
async function discardIfDuplicate(supabase: ServerSupabase, viewer: Viewer, doc: LoadedDocument, match: DuplicateMatch | null): Promise<DiscardedDuplicate | null> {
  if (!match || match.strength === "same_details") return null;
  const notice = await duplicateNotice(supabase, viewer, match);
  const { data: storagePath, error } = await supabase.rpc("delete_document", {
    p_document_id: doc.id,
    p_reason: `Duplicate of ${notice.label} (${notice.original_filename}, uploaded ${formatDate(notice.uploaded_at)})`.slice(0, 500),
  });
  throwIfDbError(error);
  await supabase.storage.from(BUCKET).remove([storagePath as string]);
  return { discarded: true, duplicate: notice, message: `${notice.message} This copy was not added again.` };
}

/**
 * Step 4–5 of the upload workflow: read the file (with the uploader's own
 * session, so storage policies apply), extract it, check identity against
 * every member the uploader may file for, match biomarkers, and store the
 * result for review. Nothing is filed until a person confirms. A copy of a
 * document already there is removed, unless the uploader said to keep it.
 */
export async function processDocument(supabase: ServerSupabase, viewer: Viewer, documentId: string, options: { keepCopy?: boolean } = {}): Promise<DocumentReview | DiscardedDuplicate> {
  const doc = await loadDocument(supabase, documentId);
  if (doc.status === "filed") throw new ApiError(409, "This document has already been filed.");

  let bytes: Uint8Array | null = null;
  try {
    const [{ data: file, error: downloadError }, biomarkers, candidates] = await Promise.all([
      supabase.storage.from(BUCKET).download(doc.storage_path),
      listBiomarkers(supabase),
      fileableMembers(supabase, viewer),
    ]);
    if (downloadError || !file) throw new ExtractionError("The uploaded file could not be read back. Please upload it again.");
    bytes = new Uint8Array(await file.arrayBuffer());
    // The browser sends the file to storage itself, after registering its size
    // and fingerprint: check that what arrived is that file.
    if (bytes.byteLength !== Number(doc.size_bytes) || (doc.content_hash && (await sha256Hex(bytes)) !== doc.content_hash)) {
      throw new ExtractionError("The stored file doesn't match the one that was registered. Please remove it and upload it again.");
    }

    const extraction = await extractDocument({
      bytes,
      mimeType: doc.mime_type,
      filename: doc.original_filename,
      biomarkers,
    });

    const index = buildBiomarkerIndex(biomarkers);
    const documentDate = isoOrNull(extraction.document_date);
    // A line with no value (a section heading, a test still pending) has
    // nothing to file.
    const results: ReviewResult[] = extraction.results.filter((r) => r.value?.trim()).map((r) => {
      const value = parseNumeric(r.value);
      const definition = index.match(r.analyte_name, r.biomarker_code, { unit: r.unit, numeric: value !== null, specimen: r.specimen });
      const range = effectiveRange(
        { reference_low: r.reference_low, reference_high: r.reference_high, unit: r.unit },
        definition,
      );
      return {
        analyte_name: r.analyte_name.slice(0, 200),
        biomarker_id: definition?.id ?? null,
        biomarker_code: definition?.code ?? null,
        biomarker_name: definition?.name ?? null,
        value_numeric: value,
        value_text: value === null ? r.value.trim().slice(0, MAX_VALUE_TEXT) : null,
        unit: r.unit?.trim().slice(0, MAX_UNIT) || null,
        reference_low: r.reference_low,
        reference_high: r.reference_high,
        reference_text: r.reference_range?.trim().slice(0, MAX_REFERENCE_TEXT) || null,
        flag: r.lab_flag ?? computeFlag(value, range.low, range.high),
        confidence: resultConfidence({ definition, value, unit: r.unit, extractorConfident: r.confident }),
        result_date: isoOrNull(r.result_date),
      };
    });

    const identity = identityFor(
      { patientName: extraction.patient_name, dateOfBirth: isoOrNull(extraction.patient_date_of_birth) },
      candidates,
    );

    const stored: StoredExtraction = {
      model: EXTRACTION_MODEL,
      extracted_at: new Date().toISOString(),
      is_health_document: extraction.is_health_document,
      summary: extraction.summary,
      patient_name: extraction.patient_name,
      patient_date_of_birth: isoOrNull(extraction.patient_date_of_birth),
      results,
      doctor_name: extraction.doctor_name?.trim().slice(0, 120) || null,
      specialty: isSpecialty(extraction.specialty) ? extraction.specialty : null,
      requested_exams: extraction.requested_exams
        .filter((e) => e.name.trim())
        .map((e) => ({
          exam_name: e.name.trim().slice(0, 200),
          exam_type: isExamType(e.exam_type) ? e.exam_type : "other",
          body_site: e.body_site?.trim().slice(0, 120) || null,
        })),
    };
    const documentType = isDocumentType(extraction.document_type) ? extraction.document_type : "other";

    const { error } = await supabase.rpc("record_document_extraction", {
      p_document_id: doc.id,
      p_extraction: stored,
      p_identity_assessment: identity,
      p_document_type: documentType,
      p_title: extraction.title.slice(0, 120),
      p_document_date: documentDate,
      p_provider: extraction.provider?.slice(0, 120) ?? null,
      p_category: categoryForType(documentType),
      p_patient_name: extraction.patient_name,
      p_patient_date_of_birth: isoOrNull(extraction.patient_date_of_birth),
    });
    throwIfDbError(error);
  } catch (error) {
    if (error instanceof ExtractionError) {
      await supabase.rpc("mark_document_failed", { p_document_id: doc.id, p_error: error.message });
    } else {
      await supabase.rpc("mark_document_failed", { p_document_id: doc.id, p_error: "Processing failed. You can retry or enter the details manually." });
      throw error;
    }
  }
  const read = await loadDocument(supabase, documentId);
  if (options.keepCopy || read.status !== "ready_for_review" || !bytes) return documentReview(supabase, viewer, read);
  const duplicate = await findCopyOf(supabase, read, bytes);
  return (await discardIfDuplicate(supabase, viewer, read, duplicate)) ?? documentReview(supabase, viewer, read, { duplicate });
}
