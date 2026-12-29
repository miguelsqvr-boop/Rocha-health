import { z } from "zod";
import { ApiError, json, readJson, route } from "@/lib/api";
import { completeByChosenResults } from "@/lib/documents/exam-results";

const CompleteInput = z.object({
  memberId: z.string().uuid(),
  kind: z.enum(["request", "reminder"]),
  // All the open lab tests of a prescription are confirmed together.
  ids: z.array(z.string().uuid()).min(1).max(100),
  documentId: z.string().uuid(),
});

/**
 * "Yes, it's done": the person confirmed that a filed document is the result
 * of an exam to do. Requested exams are linked by link_exam_results() (same
 * person only, write access, audited); reminders are updated under RLS.
 */
export const POST = route({ mutates: true }, async ({ supabase }, request: Request) => {
  const { memberId, ...choice } = await readJson(request, (v) => CompleteInput.parse(v));
  const { completed, failed } = await completeByChosenResults(supabase, memberId, [choice]);
  if (failed) throw new ApiError(409, "This couldn't be marked as done. Reload the page and try again.");
  return json({ completed });
});
