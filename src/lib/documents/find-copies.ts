import "server-only";
import { ApiError, throwIfDbError } from "@/lib/api";
import type { ServerSupabase } from "@/lib/supabase/server";
import { compareDocuments, type Comparison } from "@/lib/ai/compare-documents";
import { listMembers } from "@/lib/data/queries";
import { documentTypeInfo } from "@/lib/domain/taxonomy";
import { duplicateStrength, groupCopies, mayBeCopy, resultAgreement, type CopyVerdict, type DuplicateResult, type FiledCandidate } from "./duplicates";
import { BUCKET } from "./file-types";
import type { CopyGroup, CopyItem, CopyScan } from "./review";

const PAGE = 500;
/** Pairs without results to compare are read side by side by Claude: at most this many, a few at a time. */
const MAX_COMPARISONS = 60;
const AT_ONCE = 5;
/** No new comparison starts after this, so the last ones finish within the request's 5 minutes. */
const STARTING_MS = 150_000;

const pairKey = (a: { id: string }, b: { id: string }) => [a.id, b.id].sort().join();

type Row = Omit<FiledCandidate, "results" | "patient_name" | "links" | "progress"> & {
  extracted_patient_name: string | null;
  storage_path: string;
  mime_type: string;
  results: DuplicateResult[] | null;
};
type Doc = FiledCandidate & Pick<Row, "storage_path" | "mime_type">;

/** Every row of a query: the API returns a limited number at a time, and a cut-off list would hide copies. */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: Parameters<typeof throwIfDbError>[0] }>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    throwIfDbError(error);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length === 0) return rows;
  }
}

/**
 * Documents that are in the records twice. Compared by their
 * results when they have some, otherwise by Claude reading both files (see
 * mayBeCopy). `earlier` holds the pairs a previous check already compared
 * without finding a copy. Everything runs with the Super Admin's own session.
 */
export async function findCopies(supabase: ServerSupabase, earlier: CopyScan["compared"] = {}): Promise<CopyScan> {
  const [rows, members] = await Promise.all([
    allRows<Row>((from, to) => supabase
      .from("documents")
      .select("id, status, member_id, original_filename, created_at, document_date, document_type, title, provider, extracted_patient_name, storage_path, mime_type, results:extraction->results")
      .is("deleted_at", null).order("id").range(from, to)),
    listMembers(supabase),
  ]);
  const filed = new Map<string, DuplicateResult[]>();
  const links = new Map<string, number>();
  const progress = new Map<string, number>();
  const count = (map: Map<string, number>, id: string) => map.set(id, (map.get(id) ?? 0) + 1);
  // In slices: the ids travel in the address of the request.
  const slices = Array.from({ length: Math.ceil(rows.length / 100) }, (_, i) => rows.slice(i * 100, (i + 1) * 100).map((r) => r.id));
  await Promise.all(slices.map(async (ids) => {
    const [results, exams, linked] = await Promise.all([
      allRows<DuplicateResult & { source_document_id: string }>((from, to) => supabase
        .from("health_results").select("source_document_id, analyte_name, value_numeric, value_text").in("source_document_id", ids).order("id").range(from, to)),
      allRows<{ source_document_id: string }>((from, to) => supabase
        .from("requested_exams").select("source_document_id").in("source_document_id", ids).neq("status", "to_do").order("id").range(from, to)),
      allRows<{ result_document_id: string }>((from, to) => supabase
        .from("requested_exams").select("result_document_id").in("result_document_id", ids).order("id").range(from, to)),
    ]);
    for (const r of results) filed.set(r.source_document_id, [...(filed.get(r.source_document_id) ?? []), { ...r, value_numeric: r.value_numeric === null ? null : Number(r.value_numeric) }]);
    for (const e of exams) count(progress, e.source_document_id);
    for (const e of linked) count(links, e.result_document_id);
  }));
  // What was filed counts, with any corrections made since; else what was read.
  const docs: Doc[] = rows.map(({ extracted_patient_name, ...r }) => ({
    ...r,
    patient_name: extracted_patient_name,
    results: filed.get(r.id) ?? r.results ?? [],
    links: links.get(r.id) ?? 0,
    progress: progress.get(r.id) ?? 0,
  }));

  const verdicts = new Map<string, Comparison>(Object.entries(earlier));
  const toCompare: [Doc, Doc][] = [];
  docs.forEach((a, i) => docs.slice(i + 1).forEach((b) => { if (!verdicts.has(pairKey(a, b)) && mayBeCopy(a, b)) toCompare.push([a, b]); }));
  // The likeliest first, in case there are more than can be compared now.
  const likeliness = ([a, b]: [Doc, Doc]) => (duplicateStrength(a, b) ? 4 : 0) + (a.document_date === b.document_date ? 2 : 0) + (a.document_type === b.document_type ? 1 : 0);
  toCompare.sort((x, y) => likeliness(y) - likeliness(x));
  const queue = toCompare.slice(0, MAX_COMPARISONS);
  const stopAt = Date.now() + STARTING_MS;
  let compared = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (Date.now() < stopAt) {
      const pair = queue.shift();
      if (!pair) return;
      compared += 1;
      const [a, b] = pair;
      const [x, y] = await Promise.all([readFile(supabase, a.storage_path), readFile(supabase, b.storage_path)]);
      verdicts.set(pairKey(a, b), x && y ? await compareDocuments({ bytes: x, mimeType: a.mime_type }, { bytes: y, mimeType: b.mime_type }) : "unsure");
    }
  }));

  const compare = (keep: Doc, copy: Doc): CopyVerdict | null => {
    const strength = duplicateStrength(keep, copy);
    const verdict = verdicts.get(pairKey(keep, copy));
    let found: CopyVerdict | null = null;
    if (strength === "same_results") {
      found = resultAgreement(keep.results, copy.results) === 1
        ? { certain: true, reason: "Same date and the same results, value for value." }
        : { certain: false, reason: "Same date and almost the same results: a few values differ. Check which one is right." };
    } else if (verdict === "same") {
      found = {
        certain: true,
        reason: `The two files were compared: they are the same document.${keep.document_date === copy.document_date ? "" : " They were saved with different dates, so check the date of the one you keep."}`,
      };
    } else if (strength === "same_details" && verdict !== "different") {
      found = { certain: false, reason: "Same date, type, provider and title, but the files couldn't be compared. Check them." };
    }
    if (!found) return null;
    if (keep.member_id && copy.member_id && keep.member_id !== copy.member_id) return { certain: false, reason: "The same document is filed under two people. Check who it belongs to." };
    if (copy.progress > 0) return { certain: false, reason: "Some of its exams are marked booked or done, which deleting it would lose." };
    return found;
  };

  const names = new Map(members.map((m) => [m.id, m.display_name]));
  const item = (d: Doc): CopyItem => ({
    id: d.id,
    title: d.title ?? documentTypeInfo(d.document_type).label,
    member: d.member_id ? (names.get(d.member_id) ?? null) : null,
    documentDate: d.document_date,
    provider: d.provider,
    filename: d.original_filename,
    uploadedAt: d.created_at,
    filed: d.status === "filed",
  });
  const groups: CopyGroup[] = groupCopies(docs, compare).map((g) => ({
    keep: item(g.keep),
    copies: g.copies.map((c) => ({ ...item(c.doc), certain: c.certain, reason: c.reason })),
  }));
  return {
    groups,
    checked: rows.length,
    notCompared: toCompare.length - compared,
    compared: Object.fromEntries([...verdicts].filter((v): v is [string, "different" | "unsure"] => v[1] !== "same")),
  };
}

export async function readFile(supabase: ServerSupabase, path: string): Promise<Uint8Array | null> {
  const { data } = await supabase.storage.from(BUCKET).download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
}

/**
 * Deletes copies, each only while the document it repeats is still there.
 * Exams whose result was the copy are linked to the kept document first.
 */
export async function deleteCopies(supabase: ServerSupabase, copies: { id: string; keepId: string }[]): Promise<{ deleted: string[]; failed: number }> {
  const removing = new Set(copies.map((c) => c.id));
  if (copies.some((c) => removing.has(c.keepId))) throw new ApiError(400, "One copy of each document has to stay.");
  const deleted: string[] = [];
  for (const { id, keepId } of copies) {
    try {
      const { data: pair, error } = await supabase.from("documents")
        .select("id, status, member_id, title, original_filename").in("id", [id, keepId]).is("deleted_at", null);
      throwIfDbError(error);
      const keep = pair?.find((d) => d.id === keepId);
      const copy = pair?.find((d) => d.id === id);
      if (!keep || !copy) throw new ApiError(409, "Already deleted.");
      if (keep.status === "filed" && keep.member_id === copy.member_id) {
        const { data: exams, error: examsError } = await supabase.from("requested_exams").select("id").eq("result_document_id", id);
        throwIfDbError(examsError);
        if (exams?.length) {
          const { error: linkError } = await supabase.rpc("link_exam_results", { p_exam_ids: exams.map((e) => e.id), p_document_id: keepId, p_automatic: true });
          throwIfDbError(linkError);
        }
      }
      const { data: path, error: deleteError } = await supabase.rpc("delete_document", {
        p_document_id: id,
        p_reason: `Repeated copy of ${keep.title ?? "a document"} (${keep.original_filename})`.slice(0, 500),
      });
      throwIfDbError(deleteError);
      deleted.push(id);
      await supabase.storage.from(BUCKET).remove([path as string]);
    } catch (error) {
      console.error("Deleting a repeated document failed", (error as Error).message);
    }
  }
  return { deleted, failed: copies.length - deleted.length };
}
