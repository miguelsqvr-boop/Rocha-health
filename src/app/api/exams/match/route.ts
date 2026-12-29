import { z } from "zod";
import { ApiError, json, readJson, route } from "@/lib/api";
import { checkPendingExams } from "@/lib/documents/exam-results";
import { env } from "@/lib/env";

export const maxDuration = 60;

const MatchInput = z.object({
  // Pairs "exam|document" already answered "no, still to do".
  dismissed: z.array(z.string().max(80)).max(500).optional(),
}).and(z.union([z.object({ requestId: z.string().uuid() }), z.object({ memberId: z.string().uuid() })]));

/**
 * Looks for the results of a person's exams to do among their filed
 * documents: for one request ("Find results"), or for everything pending
 * (checked when a page lists it). Clear results mark the exam done; possible
 * ones are returned for the person to confirm (/api/exams/complete). Read
 * through RLS; links are written by link_exam_results(), which checks write
 * access and audits.
 */
export const POST = route({ mutates: true }, async ({ supabase }, request: Request) => {
  const input = await readJson(request, (v) => MatchInput.parse(v));
  if (!env.anthropicConfigured()) throw new ApiError(503, "Claude isn't set up, so exams to do can't be checked.");
  if ("memberId" in input) return json(await checkPendingExams(supabase, { memberId: input.memberId, dismissed: input.dismissed }));
  const { data: doc } = await supabase
    .from("documents")
    .select("id, member_id, document_type")
    .eq("id", input.requestId)
    .eq("status", "filed")
    .maybeSingle();
  if (!doc || doc.document_type !== "exam_request" || !doc.member_id) throw new ApiError(404, "Exam request not found.");
  const { data: exams } = await supabase.from("requested_exams").select("id").eq("source_document_id", doc.id);
  return json(await checkPendingExams(supabase, { memberId: doc.member_id, examIds: (exams ?? []).map((e) => e.id), dismissed: input.dismissed }));
});
