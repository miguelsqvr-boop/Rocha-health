import { ApiError, json, readJson, route, throwIfDbError } from "@/lib/api";
import { ReminderInput } from "@/lib/validation";

/** Set when an exam is due. RLS: the member themself or the Super Admin; audited by the row trigger. */
export const POST = route({ mutates: true }, async ({ supabase }, request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const input = await readJson(request, (v) => ReminderInput.parse(v));
  const { data: member } = await supabase.from("family_members").select("id, family_id").eq("id", id).maybeSingle();
  if (!member) throw new ApiError(404, "Family member not found.");
  const { error } = await supabase.from("exam_reminders").insert({
    family_id: member.family_id,
    member_id: member.id,
    title: input.title,
    exam_type: input.examType,
    due_on: input.dueOn,
    repeat_months: input.repeatMonths,
    notes: input.notes || null,
  });
  throwIfDbError(error);
  return json({ ok: true }, 201);
});
