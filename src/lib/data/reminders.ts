import "server-only";
import type { ServerSupabase } from "@/lib/supabase/server";
import { completeReminder, isForTheNextOne, reminderFor, type ExamReminder } from "@/lib/domain/reminders";

/**
 * Requested exams were just marked done: the reminders set for them are done
 * too (a repeating one moves to its next date). With the caller's own
 * session, so RLS decides. A whole request's due date isn't handled here: the
 * database completes it with the last exam (app.sync_exam_request_reminder).
 * Never throws: the exam itself is already saved.
 * byResult: done because its result was filed on that date, so a reminder set
 * since then for a later date ("again in 6 months") stays open.
 */
export async function completeRemindersOf(supabase: ServerSupabase, examIds: string[], byResult?: { date: string | null }): Promise<void> {
  if (examIds.length === 0) return;
  const { data: exams } = await supabase.from("requested_exams").select("member_id, exam_name, event_date").in("id", examIds).eq("status", "done");
  if (!exams?.length) return;
  const { data } = await supabase
    .from("exam_reminders")
    .select("*")
    .in("member_id", [...new Set(exams.map((e) => e.member_id))])
    .eq("done", false);
  const all = (data ?? []) as (Pick<ExamReminder, "id" | "member_id" | "title" | "due_on" | "repeat_months" | "done" | "request_document_id"> & { created_at: string })[];
  const open = byResult?.date ? all.filter((r) => !isForTheNextOne(r, byResult.date!)) : all;
  const today = new Date().toISOString().slice(0, 10);
  const updates = new Map(exams.flatMap((exam) => {
    const reminder = reminderFor(open, exam.member_id, exam.exam_name);
    return reminder ? [[reminder.id, completeReminder(reminder, exam.event_date ?? today)] as const] : [];
  }));
  for (const [id, update] of updates) {
    const { error } = await supabase.from("exam_reminders").update(update).eq("id", id);
    if (error) console.error("Completing a reminder failed", error.code);
  }
}
