import { z } from "zod";
import { ApiError, json, readJson, route, throwIfDbError } from "@/lib/api";
import { requestReminderDetails } from "@/lib/domain/reminders";
import { calendarDate } from "@/lib/validation";

const DueDateInput = z.object({ dueOn: calendarDate.nullable() });

/**
 * One due date for a whole exam request (null removes it). Kept as the
 * request's reminder; the database marks it done once all its exams are. RLS:
 * the member themself or the Super Admin; audited by the row trigger.
 */
export const PUT = route({ mutates: true }, async ({ supabase }, request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const { dueOn } = await readJson(request, (v) => DueDateInput.parse(v));
  const { data: doc, error } = await supabase
    .from("documents")
    .select("id, family_id, member_id, doctor_name, requested_exams(exam_type, status)")
    .eq("id", id).eq("status", "filed").eq("document_type", "exam_request").is("deleted_at", null)
    .maybeSingle();
  throwIfDbError(error);
  if (!doc) throw new ApiError(404, "Exam request not found.");

  const { data: current, error: readError } = await supabase.from("exam_reminders").select("id").eq("request_document_id", id).maybeSingle();
  // 42703: the column isn't there yet (supabase/migrations/20261229000100).
  if (readError?.code === "42703") throw new ApiError(503, "Due dates for a whole request need a database update first.");
  throwIfDbError(readError);

  if (current) {
    const query = supabase.from("exam_reminders");
    const { data, error: writeError } = await (dueOn ? query.update({ due_on: dueOn }) : query.delete()).eq("id", current.id).select("id");
    throwIfDbError(writeError);
    // RLS leaves out what this person may see but not change.
    if (!data?.length) throw new ApiError(403, "You can't change this due date.");
  } else if (dueOn) {
    const exams = doc.requested_exams as { exam_type: string; status: string }[];
    if (!exams.some((e) => e.status !== "done")) throw new ApiError(400, "All the exams on this request are already done.");
    const { error: insertError } = await supabase.from("exam_reminders").insert({
      family_id: doc.family_id, member_id: doc.member_id, request_document_id: doc.id, due_on: dueOn,
      ...requestReminderDetails(exams, doc.doctor_name),
    });
    throwIfDbError(insertError);
  }
  return json({ ok: true });
});
