import "server-only";
import type { ServerSupabase } from "@/lib/supabase/server";
import { allRows } from "@/lib/data/all-rows";
import { completeRemindersOf } from "@/lib/data/reminders";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { examItems, possibleResultPairs, unlikelyResultPairs } from "@/lib/domain/exams";
import { normalizeText } from "@/lib/domain/names";
import { canAnswerReminder, completeReminder, describeRepeat, type ExamReminder } from "@/lib/domain/reminders";
import { documentTypeInfo } from "@/lib/domain/taxonomy";
import { matchExamsToResults, type DocumentToMatch, type ExamToMatch } from "@/lib/ai/match-exams";
import type { ExamResultOnFile, ExamToComplete, PossiblyDone, ReviewRequestedExam } from "./review";

export interface LinkedResult {
  exam_name: string;
  document_title: string;
  document_date: string | null;
}

interface OpenExamRow {
  id: string;
  /** The request it is on. */
  source_document_id: string;
  exam_name: string;
  exam_type: string;
  body_site: string | null;
  /** When someone last changed its progress; null if no one has. */
  updated_at: string | null;
  request: { document_date: string | null; doctor_name: string | null } | null;
}

/** What is matched and marked done in one go: an exam, or a request's open lab tests together. */
interface OpenItem {
  id: string;
  name: string;
  exams: OpenExamRow[];
}

function openItems(exams: OpenExamRow[]): OpenItem[] {
  const requests = new Map<string, OpenExamRow[]>();
  for (const e of exams) requests.set(e.source_document_id, [...(requests.get(e.source_document_id) ?? []), e]);
  return [...requests].flatMap(([request, list]) => examItems(list).map((item) => ({
    id: item.exams.length > 1 ? `lab:${request}` : item.exams[0].id, name: item.name, exams: item.exams,
  })));
}

const idsOf = (item: OpenItem) => item.exams.map((e) => e.id);

type OpenReminder = Pick<ExamReminder, "id" | "title" | "exam_type" | "due_on" | "repeat_months" | "last_done_on"> & { created_at: string };

/** A person's requested exams that are to do or booked. */
async function openExams(supabase: ServerSupabase, memberId: string, ids?: string[]): Promise<OpenExamRow[]> {
  let query = supabase
    .from("requested_exams")
    .select("id, source_document_id, exam_name, exam_type, body_site, updated_at, request:documents(document_date, doctor_name)")
    .eq("member_id", memberId)
    .in("status", ["to_do", "scheduled"]);
  if (ids) query = query.in("id", ids);
  const { data, error } = await query.order("sort_order");
  if (error) throw error;
  return (data ?? []) as unknown as OpenExamRow[];
}

async function openReminders(supabase: ServerSupabase, memberId: string, ids?: string[]): Promise<OpenReminder[]> {
  let query = supabase
    .from("exam_reminders")
    .select("*")
    .eq("member_id", memberId)
    .eq("done", false);
  if (ids) query = query.in("id", ids);
  const { data, error } = await query;
  if (error) throw error;
  // A whole request's due date waits for its exams, not for a result of its own.
  return ((data ?? []) as (OpenReminder & { request_document_id?: string | null })[]).filter((r) => !r.request_document_id);
}

interface Match {
  /** An OpenItem or a reminder. */
  examId: string;
  documentId: string;
  /** Lab tests of a request that the document doesn't report. */
  missing: string[];
  /** Clearly its result, of the expected type and date: no need to ask. */
  sure: boolean;
}

const pairKey = (examId: string, documentId: string) => `${examId}|${documentId}`;

/**
 * Which of a person's open exams and reminders these documents report. Claude
 * is only asked when the type and date of a document fit at least one.
 * Pairs in "dismissed" were already answered "no, still to do".
 */
async function findMatches(items: OpenItem[], reminders: OpenReminder[], documents: DocumentToMatch[], dismissed: string[] = []): Promise<Match[]> {
  // Lab tests of one request go by the same id: one test the document can report is enough to compare them all.
  const open = items.flatMap((item) => item.exams.map((e) => ({ id: item.id, exam_type: e.exam_type, requested_on: e.request?.document_date ?? null })));
  const likely = [
    ...possibleResultPairs(open, documents),
    ...reminders.flatMap((r) => documents.filter((d) => canAnswerReminder(r, d)).map((d) => ({ examId: r.id, documentId: d.id }))),
  ];
  const isLikely = new Set(likely.map((p) => pairKey(p.examId, p.documentId)));
  const answered = new Set(dismissed);
  const pairs = [...new Map([...likely, ...unlikelyResultPairs(open, documents)].map((p) => [pairKey(p.examId, p.documentId), p])).entries()]
    .filter(([key]) => !answered.has(key)).map(([, pair]) => pair);
  if (pairs.length === 0) return [];
  const examIds = new Set(pairs.map((p) => p.examId));
  const documentIds = new Set(pairs.map((p) => p.documentId));
  const toMatch: ExamToMatch[] = [
    ...items.map(({ id, name, exams }) => ({
      id, name, exam_types: [...new Set(exams.map((e) => e.exam_type))], body_site: exams.length > 1 ? null : exams[0].body_site,
      ...(exams.length > 1 ? { tests: exams.map((e) => e.exam_name) } : {}),
      requested_on: exams[0].request?.document_date ?? null, doctor: exams[0].request?.doctor_name ?? null,
    })),
    ...reminders.map((r) => ({ id: r.id, name: r.title, exam_types: [r.exam_type], body_site: null, requested_on: null, doctor: null, due_on: r.due_on })),
  ];
  const matches = await matchExamsToResults({
    exams: toMatch.filter((e) => examIds.has(e.id)),
    documents: documents.filter((d) => documentIds.has(d.id)),
    allowed: pairs,
  });
  return matches.map((m) => ({ examId: m.examId, documentId: m.documentId, missing: m.missing, sure: m.certain && m.missing.length === 0 && isLikely.has(pairKey(m.examId, m.documentId)) }));
}

/** One exam, one result: a sure match before a possible one, then the most recent. */
function bestMatches(matches: Match[], documents: DocumentToMatch[]): Map<string, Match> {
  const date = new Map(documents.map((d) => [d.id, d.document_date ?? ""]));
  const best = new Map<string, Match>();
  for (const m of matches) {
    const current = best.get(m.examId);
    if (!current || (m.sure === current.sure ? date.get(m.documentId)! > date.get(current.documentId)! : m.sure)) best.set(m.examId, m);
  }
  return best;
}

/** A person's filed documents that can report an exam (dated ones, newest first), or only the given ones. */
async function filedResults(supabase: ServerSupabase, memberId: string, ids?: string[]): Promise<(DocumentToMatch & { document_date: string })[]> {
  let query = supabase
    .from("documents")
    .select("id, document_type, title, document_date, provider, summary:extraction->>summary")
    .eq("member_id", memberId)
    .eq("status", "filed")
    .neq("document_type", "exam_request")
    .not("document_date", "is", null);
  if (ids) query = query.in("id", ids);
  const { data, error } = await query.order("document_date", { ascending: false }).limit(200);
  if (error) throw error;
  const docs = (data ?? []) as (Omit<DocumentToMatch, "tests"> & { document_date: string })[];
  if (docs.length === 0) return [];
  const tests = await allRows<{ source_document_id: string; analyte_name: string }>((from, to) => supabase
    .from("health_results").select("source_document_id, analyte_name").in("source_document_id", docs.map((d) => d.id)).order("id").range(from, to));
  const testsByDoc = new Map<string, string[]>();
  for (const t of tests) testsByDoc.set(t.source_document_id, [...(testsByDoc.get(t.source_document_id) ?? []), t.analyte_name]);
  return docs.map((d) => ({ ...d, tests: testsByDoc.get(d.id) ?? [] }));
}

const titleOf = (d: DocumentToMatch) => d.title ?? documentTypeInfo(d.document_type).label;

const requestDetail = ({ exams: [e] }: OpenItem) =>
  ["Requested", e.request?.document_date && formatDate(e.request.document_date), e.request?.doctor_name && `by ${e.request.doctor_name}`].filter(Boolean).join(" ");
const reminderDetail = (r: OpenReminder) => [`Reminder due ${formatDate(r.due_on)}`, describeRepeat(r.repeat_months)].filter(Boolean).join(", ");

/**
 * While a result is being reviewed: the exams still to do that it reports, so
 * the uploader sees what saving it will mark done. Nothing is changed here.
 * Throws when it can't tell, so the screen can say so.
 */
export async function examsReportedBy(supabase: ServerSupabase, memberId: string, document: DocumentToMatch): Promise<ExamToComplete[]> {
  const [exams, reminders] = await Promise.all([openExams(supabase, memberId), openReminders(supabase, memberId)]);
  const matched = new Map((await findMatches(openItems(exams), reminders, [document])).map((m) => [m.examId, m]));
  const requested = openItems(exams).filter((item) => matched.has(item.id));
  // Marking a requested exam done completes the reminder of the same name too.
  const names = new Set(requested.flatMap((item) => item.exams.map((e) => normalizeText(e.exam_name))));
  return [
    ...requested.map((item): ExamToComplete => ({
      kind: "request", id: item.id, ids: idsOf(item), name: item.name, detail: requestDetail(item), missing: matched.get(item.id)!.missing, sure: matched.get(item.id)!.sure,
    })),
    ...reminders.filter((r) => matched.has(r.id) && !names.has(normalizeText(r.title))).map((r): ExamToComplete => ({
      kind: "reminder", id: r.id, ids: [r.id], name: r.title, detail: reminderDetail(r), missing: [], sure: matched.get(r.id)!.sure,
    })),
  ];
}

/**
 * While an exam request is being reviewed: which of its exams already have a
 * result in the person's records. Nothing is changed here. Throws when it
 * can't tell, so the screen can say so.
 */
export async function resultsOnFile(
  supabase: ServerSupabase,
  memberId: string,
  request: { date: string; doctor: string | null; exams: ReviewRequestedExam[] },
): Promise<ExamResultOnFile[]> {
  const documents = await filedResults(supabase, memberId);
  // Not saved yet, so each exam goes by its position.
  const exams = request.exams.map((e, i): OpenExamRow => ({
    id: String(i), source_document_id: "", exam_name: e.exam_name, exam_type: e.exam_type, body_site: e.body_site, updated_at: null,
    request: { document_date: request.date, doctor_name: request.doctor },
  }));
  const items = openItems(exams);
  const best = bestMatches(await findMatches(items, [], documents), documents);
  return items.flatMap((item) => {
    const m = best.get(item.id);
    const doc = documents.find((d) => d.id === m?.documentId);
    return m && doc ? [{ exams: idsOf(item).map(Number), missing: m.missing, document_id: doc.id, document_title: titleOf(doc), document_date: doc.document_date, sure: m.sure }] : [];
  });
}

/**
 * Marks exams done by a filed result. Requested exams go through
 * link_exam_results() (same person only, audited); reminders are updated
 * under RLS and audited by their trigger. Returns the names now done.
 */
export async function completeByResult(
  supabase: ServerSupabase,
  input: { memberId: string; documentId: string; documentDate: string; examIds: string[]; reminderIds: string[]; automatic: boolean },
): Promise<{ completed: string[]; failed: boolean }> {
  const completed: string[] = [];
  let failed = false;
  try {
    // Only what is still open: it may have been marked done since.
    const exams = input.examIds.length ? await openExams(supabase, input.memberId, input.examIds) : [];
    if (exams.length > 0) {
      const ids = exams.map((e) => e.id);
      // The database takes up to 100 at a time.
      for (let i = 0; i < ids.length; i += 100) {
        const { error } = await supabase.rpc("link_exam_results", { p_exam_ids: ids.slice(i, i + 100), p_document_id: input.documentId, p_automatic: input.automatic });
        if (error) throw error;
      }
      completed.push(...openItems(exams).map((item) => item.name));
      await completeRemindersOf(supabase, ids, { date: input.documentDate });
    }
  } catch (error) {
    console.error("Linking exams to their result failed", error);
    failed = true;
  }
  try {
    const reminders = input.reminderIds.length ? await openReminders(supabase, input.memberId, input.reminderIds) : [];
    for (const r of reminders) {
      const { data, error } = await supabase.from("exam_reminders").update(completeReminder(r, input.documentDate)).eq("id", r.id).eq("done", false).select("id");
      if (error || !data?.length) {
        console.error("Completing a reminder failed", error?.code);
        failed = true;
      } else {
        completed.push(r.title);
      }
    }
  } catch (error) {
    console.error("Completing reminders failed", error);
    failed = true;
  }
  return { completed, failed };
}

/**
 * Marks exams done by the filed documents a person chose for them. The
 * documents are read with their own session and must be the same person's.
 */
export async function completeByChosenResults(
  supabase: ServerSupabase,
  memberId: string,
  choices: { kind: ExamToComplete["kind"]; ids: string[]; documentId: string }[],
): Promise<{ completed: string[]; failed: boolean }> {
  if (choices.length === 0) return { completed: [], failed: false };
  const { data, error } = await supabase
    .from("documents").select("id, document_date")
    .eq("member_id", memberId).eq("status", "filed").in("id", [...new Set(choices.map((c) => c.documentId))]);
  if (error) console.error("Reading the chosen results failed", error.code);
  const dates = new Map((data ?? []).map((d) => [d.id as string, d.document_date as string | null]));
  const completed: string[] = [];
  let failed = choices.some((c) => !dates.get(c.documentId));
  for (const [documentId, documentDate] of dates) {
    if (!documentDate) continue;
    const ids = (kind: ExamToComplete["kind"]) => choices.filter((c) => c.kind === kind && c.documentId === documentId).flatMap((c) => c.ids);
    const done = await completeByResult(supabase, { memberId, documentId, documentDate, examIds: ids("request"), reminderIds: ids("reminder"), automatic: false });
    completed.push(...done.completed);
    failed ||= done.failed;
  }
  return { completed, failed };
}

/**
 * The uploader unticked these: a result seemed clear, but they still have to
 * be done. Recorded as a change by that person, so that checking the records
 * again, on any device, never marks them done without asking. Never throws:
 * the document is already filed.
 */
export async function keepToDo(supabase: ServerSupabase, memberId: string, examIds: string[]): Promise<void> {
  if (examIds.length === 0) return;
  const { data, error } = await supabase.from("requested_exams").select("id").eq("member_id", memberId).eq("status", "to_do").in("id", examIds);
  if (error) return console.error("Keeping exams to do failed", error.code);
  if (!data?.length) return;
  const { error: updateError } = await supabase.rpc("update_requested_exams", {
    p_exam_ids: data.map((e) => e.id), p_status: "to_do", p_event_date: null, p_event_time: null, p_place: null, p_notes: null,
  });
  if (updateError) console.error("Keeping exams to do failed", updateError.code);
}

export interface PendingExamsCheck {
  linked: LinkedResult[];
  /** Possibly done already: for the person to confirm. */
  suggestions: PossiblyDone[];
  /** Some exams with a result couldn't be marked done. */
  failed: boolean;
}

/**
 * Finds the results of a person's exams to do among their filed documents.
 * Clear ones are marked done; the others, and always a prescription of
 * several lab tests, are returned to be confirmed. Scope
 * it to the exams of one request, or to newly filed documents. When looking
 * again at what was already in the records, an exam whose progress someone
 * has set (perhaps back to "to do") and reminders are never changed without
 * asking. Everything is read and written with the caller's own session.
 * Throws when it can't tell.
 */
export async function checkPendingExams(
  supabase: ServerSupabase,
  scope: { memberId: string; examIds?: string[]; documentIds?: string[]; dismissed?: string[] },
): Promise<PendingExamsCheck> {
  const result: PendingExamsCheck = { linked: [], suggestions: [], failed: false };
  const [exams, reminders] = await Promise.all([
    openExams(supabase, scope.memberId, scope.examIds),
    scope.examIds ? [] : openReminders(supabase, scope.memberId),
  ]);
  if (exams.length === 0 && reminders.length === 0) return result;
  const docs = await filedResults(supabase, scope.memberId, scope.documentIds);
  if (docs.length === 0) return result;
  const items = openItems(exams);
  const best = bestMatches(await findMatches(items, reminders, docs, scope.dismissed), docs);

  // Marking a requested exam done completes the reminder of the same name too.
  const names = new Set(items.filter((item) => best.has(item.id)).flatMap((item) => item.exams.map((e) => normalizeText(e.exam_name))));
  const matchedReminders = reminders.filter((r) => best.has(r.id) && !names.has(normalizeText(r.title)));
  const isNew = Boolean(scope.documentIds);
  const automatic = new Set([
    ...items.filter((item) => best.get(item.id)?.sure && item.exams.length === 1 && (isNew || !item.exams[0].updated_at)),
    ...matchedReminders.filter((r) => best.get(r.id)!.sure && isNew),
  ].map((e) => e.id));

  for (const doc of docs) {
    const matched = (id: string) => best.get(id)?.documentId === doc.id;
    const about = { document_id: doc.id, document_title: titleOf(doc), document_date: doc.document_date };
    const examIds = items.filter((item) => matched(item.id) && automatic.has(item.id)).flatMap(idsOf);
    const reminderIds = matchedReminders.filter((r) => matched(r.id) && automatic.has(r.id)).map((r) => r.id);
    if (examIds.length + reminderIds.length > 0) {
      const { completed, failed } = await completeByResult(supabase, {
        memberId: scope.memberId, documentId: doc.id, documentDate: doc.document_date, automatic: true, examIds, reminderIds,
      });
      result.linked.push(...completed.map((exam_name) => ({ exam_name, document_title: about.document_title, document_date: doc.document_date })));
      result.failed ||= failed;
    }
    result.suggestions.push(
      ...items.filter((item) => matched(item.id) && !automatic.has(item.id)).map((item): PossiblyDone => ({ kind: "request", id: item.id, ids: idsOf(item), name: item.name, detail: requestDetail(item), missing: best.get(item.id)!.missing, ...about })),
      ...matchedReminders.filter((r) => matched(r.id) && !automatic.has(r.id)).map((r): PossiblyDone => ({ kind: "reminder", id: r.id, ids: [r.id], name: r.title, detail: reminderDetail(r), missing: [], ...about })),
    );
  }
  return result;
}

/**
 * checkPendingExams() after something was filed. Never throws: linking is a
 * convenience, filing must not depend on it. What it leaves open is checked
 * again, and asked about, where exams to do are listed.
 */
export async function linkExamResults(
  supabase: ServerSupabase,
  scope: { memberId: string; examIds?: string[]; documentIds?: string[] },
): Promise<void> {
  if (!env.anthropicConfigured()) return;
  try {
    await checkPendingExams(supabase, scope);
  } catch (error) {
    console.error("Linking exam results failed", error);
  }
}
