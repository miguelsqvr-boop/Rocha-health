import "server-only";
import type { ServerSupabase } from "@/lib/supabase/server";
import { completeRemindersOf } from "@/lib/data/reminders";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { possibleResultPairs } from "@/lib/domain/exams";
import { normalizeText } from "@/lib/domain/names";
import { canAnswerReminder, completeReminder, describeRepeat, type ExamReminder } from "@/lib/domain/reminders";
import { documentTypeInfo } from "@/lib/domain/taxonomy";
import { matchExamsToResults, type DocumentToMatch, type ExamToMatch } from "@/lib/ai/match-exams";
import type { ExamToComplete } from "./review";

export interface LinkedResult {
  exam_name: string;
  document_title: string;
  document_date: string | null;
}

interface OpenExamRow {
  id: string;
  exam_name: string;
  exam_type: string;
  body_site: string | null;
  request: { document_date: string | null; doctor_name: string | null } | null;
}

type OpenReminder = Pick<ExamReminder, "id" | "title" | "exam_type" | "due_on" | "repeat_months" | "last_done_on"> & { created_at: string };

/** A person's requested exams that are to do or booked. */
async function openExams(supabase: ServerSupabase, memberId: string, ids?: string[]): Promise<OpenExamRow[]> {
  let query = supabase
    .from("requested_exams")
    .select("id, exam_name, exam_type, body_site, request:documents(document_date, doctor_name)")
    .eq("member_id", memberId)
    .in("status", ["to_do", "scheduled"]);
  if (ids) query = query.in("id", ids);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as unknown as OpenExamRow[];
}

async function openReminders(supabase: ServerSupabase, memberId: string, ids?: string[]): Promise<OpenReminder[]> {
  let query = supabase
    .from("exam_reminders")
    .select("id, title, exam_type, due_on, repeat_months, last_done_on, created_at")
    .eq("member_id", memberId)
    .eq("done", false);
  if (ids) query = query.in("id", ids);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as OpenReminder[];
}

/**
 * Which of a person's open exams and reminders these documents report. Claude
 * is only asked when the type and date of a document fit at least one.
 */
async function findMatches(exams: OpenExamRow[], reminders: OpenReminder[], documents: DocumentToMatch[]): Promise<{ examId: string; documentId: string }[]> {
  const pairs = [
    ...possibleResultPairs(exams.map((e) => ({ id: e.id, exam_type: e.exam_type, requested_on: e.request?.document_date ?? null })), documents),
    ...reminders.flatMap((r) => documents.filter((d) => canAnswerReminder(r, d)).map((d) => ({ examId: r.id, documentId: d.id }))),
  ];
  if (pairs.length === 0) return [];
  const examIds = new Set(pairs.map((p) => p.examId));
  const documentIds = new Set(pairs.map((p) => p.documentId));
  const toMatch: ExamToMatch[] = [
    ...exams.map((e) => ({
      id: e.id, name: e.exam_name, exam_type: e.exam_type, body_site: e.body_site,
      requested_on: e.request?.document_date ?? null, doctor: e.request?.doctor_name ?? null,
    })),
    ...reminders.map((r) => ({ id: r.id, name: r.title, exam_type: r.exam_type, body_site: null, requested_on: null, doctor: null, due_on: r.due_on })),
  ];
  return matchExamsToResults({
    exams: toMatch.filter((e) => examIds.has(e.id)),
    documents: documents.filter((d) => documentIds.has(d.id)),
    allowed: pairs,
  });
}

/**
 * While a result is being reviewed: the exams still to do that it reports, so
 * the uploader sees what saving it will mark done. Nothing is changed here.
 * Throws when it can't tell, so the screen can say so.
 */
export async function examsReportedBy(supabase: ServerSupabase, memberId: string, document: DocumentToMatch): Promise<ExamToComplete[]> {
  const [exams, reminders] = await Promise.all([openExams(supabase, memberId), openReminders(supabase, memberId)]);
  const matched = new Set((await findMatches(exams, reminders, [document])).map((m) => m.examId));
  const requested = exams.filter((e) => matched.has(e.id));
  // Marking a requested exam done completes the reminder of the same name too.
  const names = new Set(requested.map((e) => normalizeText(e.exam_name)));
  return [
    ...requested.map((e): ExamToComplete => ({
      kind: "request", id: e.id, name: e.exam_name,
      detail: ["Requested", e.request?.document_date && formatDate(e.request.document_date), e.request?.doctor_name && `by ${e.request.doctor_name}`].filter(Boolean).join(" "),
    })),
    ...reminders.filter((r) => matched.has(r.id) && !names.has(normalizeText(r.title))).map((r): ExamToComplete => ({
      kind: "reminder", id: r.id, name: r.title,
      detail: [`Reminder due ${formatDate(r.due_on)}`, describeRepeat(r.repeat_months)].filter(Boolean).join(", "),
    })),
  ];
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
      const { error } = await supabase.rpc("link_exam_results", { p_exam_ids: ids, p_document_id: input.documentId, p_automatic: input.automatic });
      if (error) throw error;
      completed.push(...exams.map((e) => e.exam_name));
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
 * Finds the results of a person's open requested exams among their filed
 * documents and links them (marking the exams done). Scope it to the exams of
 * one request, or to newly filed documents, which are also checked against
 * the person's reminders. Everything is read and written with the caller's
 * own session. Never throws: linking is a convenience, filing must not depend
 * on it.
 */
export async function linkExamResults(
  supabase: ServerSupabase,
  scope: { memberId: string; examIds?: string[]; documentIds?: string[] },
): Promise<LinkedResult[]> {
  try {
    if (!env.anthropicConfigured()) return [];
    const [exams, reminders] = await Promise.all([
      openExams(supabase, scope.memberId, scope.examIds),
      scope.documentIds ? openReminders(supabase, scope.memberId) : [],
    ]);
    if (exams.length === 0 && reminders.length === 0) return [];

    let docQuery = supabase
      .from("documents")
      .select("id, document_type, title, document_date, provider, summary:extraction->>summary")
      .eq("member_id", scope.memberId)
      .eq("status", "filed")
      .neq("document_type", "exam_request");
    if (scope.documentIds) docQuery = docQuery.in("id", scope.documentIds);
    const { data: docData } = await docQuery.order("document_date", { ascending: false, nullsFirst: false }).limit(200);
    const docs = (docData ?? []) as Omit<DocumentToMatch, "tests">[];
    if (docs.length === 0) return [];

    const { data: tests } = await supabase.from("health_results").select("source_document_id, analyte_name").in("source_document_id", docs.map((d) => d.id));
    const testsByDoc = new Map<string, string[]>();
    for (const t of tests ?? []) testsByDoc.set(t.source_document_id!, [...(testsByDoc.get(t.source_document_id!) ?? []), t.analyte_name]);

    const matches = await findMatches(exams, reminders, docs.map((d) => ({ ...d, tests: testsByDoc.get(d.id) ?? [] })));
    // One exam, one result: the most recent matching document.
    const byExam = new Map<string, string>();
    for (const m of matches) {
      const current = byExam.get(m.examId);
      const date = (id: string) => docs.find((d) => d.id === id)?.document_date ?? "";
      if (!current || date(m.documentId) > date(current)) byExam.set(m.examId, m.documentId);
    }

    const linked: LinkedResult[] = [];
    for (const doc of docs) {
      const ids = [...byExam].filter(([, documentId]) => documentId === doc.id).map(([id]) => id);
      if (ids.length === 0 || !doc.document_date) continue;
      const requested = exams.filter((e) => ids.includes(e.id));
      const names = new Set(requested.map((e) => normalizeText(e.exam_name)));
      const { completed } = await completeByResult(supabase, {
        memberId: scope.memberId, documentId: doc.id, documentDate: doc.document_date, automatic: true,
        examIds: requested.map((e) => e.id),
        reminderIds: reminders.filter((r) => ids.includes(r.id) && !names.has(normalizeText(r.title))).map((r) => r.id),
      });
      for (const exam_name of completed) {
        linked.push({ exam_name, document_title: doc.title ?? documentTypeInfo(doc.document_type).label, document_date: doc.document_date });
      }
    }
    return linked;
  } catch (error) {
    console.error("Linking exam results failed", error);
    return [];
  }
}
