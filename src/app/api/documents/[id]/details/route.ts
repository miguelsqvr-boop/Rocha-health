import { z } from "zod";
import { ApiError, json, readJson, route, throwIfDbError } from "@/lib/api";
import { categoryLabels } from "@/lib/data/queries";
import { buildFilingPath, categoryForType, DOCUMENT_TYPE_CODES } from "@/lib/domain/taxonomy";
import { DoctorInput, RequestedExamInput } from "@/lib/documents/inputs";

const DetailsInput = z.object({
  documentType: z.enum(DOCUMENT_TYPE_CODES as [string, ...string[]]),
  title: z.string().trim().min(1).max(120),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  provider: z.string().trim().max(120).nullable(),
  // Left out: unchanged. Null or empty: cleared.
  ...DoctorInput,
  // Left out: unchanged. An array replaces the exams of an exam request.
  requestedExams: z.array(RequestedExamInput).max(100).optional(),
});

const EXAM_FIELDS = "id, exam_name, exam_type, body_site";

/**
 * Super Admin: correct a filed document's extracted details (audited with
 * before/after). Answers with the exam list as it now is in the database, and
 * never says "saved" when that isn't what was sent.
 */
export const PATCH = route({ mutates: true, superAdmin: true }, async ({ supabase }, request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const input = await readJson(request, (v) => DetailsInput.parse(v));
  const labels = await categoryLabels(supabase);
  let requestedExams = input.requestedExams;
  if (requestedExams?.some((e) => e.id)) {
    // An exam that is no longer there (changed on another device) is added
    // again: updating it by its old id would silently drop the correction.
    const { data, error } = await supabase.from("requested_exams").select("id").eq("source_document_id", id);
    throwIfDbError(error);
    const current = new Set((data ?? []).map((e) => e.id));
    requestedExams = requestedExams.map((e) => (e.id && !current.has(e.id) ? { ...e, id: undefined } : e));
  }
  const { error } = await supabase.rpc("update_document_details", {
    p_document_id: id,
    p_document_type: input.documentType,
    p_title: input.title,
    p_document_date: input.documentDate,
    p_provider: input.provider || null,
    p_category: categoryForType(input.documentType),
    p_filing_path: buildFilingPath(input.documentType, input.documentDate, labels),
    p_doctor_name: input.doctorName === undefined ? null : (input.doctorName ?? ""),
    p_specialty: input.specialty === undefined ? null : (input.specialty ?? ""),
    p_requested_exams: requestedExams ?? null,
  });
  throwIfDbError(error);
  if (!requestedExams) return json({ ok: true });
  const { data: saved, error: readError } = await supabase.from("requested_exams").select(EXAM_FIELDS).eq("source_document_id", id).order("sort_order");
  throwIfDbError(readError);
  const contents = (exams: { exam_name: string; exam_type: string; body_site: string | null }[]) =>
    JSON.stringify(exams.map((e) => [e.exam_name, e.exam_type, e.body_site || null]));
  if (contents(saved ?? []) !== contents(requestedExams)) {
    console.error("Requested exams differ from what was sent", { sent: requestedExams.length, saved: saved?.length ?? 0 });
    throw new ApiError(409, "The list of exams wasn't saved as you entered it. Reload the page, check it and save again.");
  }
  return json({ ok: true, requestedExams: saved });
});
