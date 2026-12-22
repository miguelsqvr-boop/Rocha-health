import "server-only";
import type { ServerSupabase } from "@/lib/supabase/server";
import { completeReminder, reminderFor, type ExamReminder } from "@/lib/domain/reminders";

/**
 * Requested exams were just marked done: the reminders set for them are done
 * too (a repeating one moves to its next date). With the caller's own
 * session, so RLS decides. Never throws: the exam itself is already saved.
 */
export async function completeRemindersOf(supabase: ServerSupabase, examIds: string[]): Promise<void> {
  if (examIds.length === 0) return;
  const { data: exams } = await supabase.from("requested_exams").select("member_id, exam_name, event_date").in("id", examIds).eq("status", "done");
  if (!exams?.length) return;
  const { data } = await supabase
    .from("exam_reminders")
    .select("id, member_id, title, due_on, repeat_months, done")
    .in("member_id", [...new Set(exams.map((e) => e.member_id))])
    .eq("done", false);
  const open = (data ?? []) as Pick<ExamReminder, "id" | "member_id" | "title" | "due_on" | "repeat_months" | "done">[];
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
