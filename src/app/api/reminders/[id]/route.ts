import { z } from "zod";
import { ApiError, json, readJson, route, throwIfDbError } from "@/lib/api";
import { completeReminder } from "@/lib/domain/reminders";
import { calendarDate, isFutureDate, ReminderInput } from "@/lib/validation";

// One of: new details, "it was done on this day", or "it wasn't done after all".
const Change = z.union([ReminderInput, z.object({ doneOn: calendarDate }), z.object({ done: z.literal(false) })]);

type Params = { params: Promise<{ id: string }> };
const NOT_FOUND = "Reminder not found.";

/** Change a reminder or mark it done. RLS: the member themself or the Super Admin; audited by the row trigger. */
export const PATCH = route({ mutates: true }, async ({ supabase }, request: Request, { params }: Params) => {
  const { id } = await params;
  const input = await readJson(request, (v) => Change.parse(v));

  let update: Record<string, unknown>;
  if ("doneOn" in input) {
    if (isFutureDate(input.doneOn)) throw new ApiError(400, "An exam can't be done on a future date.");
    const { data: reminder, error } = await supabase.from("exam_reminders").select("*").eq("id", id).maybeSingle();
    throwIfDbError(error);
    if (!reminder) throw new ApiError(404, NOT_FOUND);
    if (reminder.request_document_id) throw new ApiError(400, "Mark its exams as done under Exam Requests.");
    update = completeReminder(reminder, input.doneOn);
  } else if ("done" in input) {
    update = { done: false, last_done_on: null };
  } else {
    update = { title: input.title, exam_type: input.examType, due_on: input.dueOn, repeat_months: input.repeatMonths, notes: input.notes || null };
  }

  const { data, error } = await supabase.from("exam_reminders").update(update).eq("id", id).select("id");
  throwIfDbError(error);
  if (!data?.length) throw new ApiError(404, NOT_FOUND);
  return json({ ok: true });
});

export const DELETE = route({ mutates: true }, async ({ supabase }, _request: Request, { params }: Params) => {
  const { id } = await params;
  const { data, error } = await supabase.from("exam_reminders").delete().eq("id", id).select("id");
  throwIfDbError(error);
  if (!data?.length) throw new ApiError(404, NOT_FOUND);
  return json({ ok: true });
});
