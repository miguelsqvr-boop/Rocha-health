import { after } from "next/server";
import { z } from "zod";
import { ApiError, json, readJson, route, throwIfDbError } from "@/lib/api";
import { categoryLabels } from "@/lib/data/queries";
import { buildFilingPath, categoryForType, DOCUMENT_TYPE_CODES } from "@/lib/domain/taxonomy";
import { DoctorInput, MAX_REFERENCE_TEXT, MAX_UNIT, MAX_VALUE_TEXT, RequestedExamInput } from "@/lib/documents/inputs";
import { completeByResult, linkExamResults } from "@/lib/documents/exam-results";
import { refreshIdentity } from "@/lib/documents/pipeline";
import { isFutureDate } from "@/lib/validation";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ResultInput = z.object({
  analyte_name: z.string().trim().min(1).max(200),
  biomarker_id: z.string().uuid().nullable(),
  value_numeric: z.number().finite().nullable(),
  value_text: z.string().max(MAX_VALUE_TEXT).nullable(),
  unit: z.string().max(MAX_UNIT).nullable(),
  reference_low: z.number().finite().nullable(),
  reference_high: z.number().finite().nullable(),
  reference_text: z.string().max(MAX_REFERENCE_TEXT).nullable(),
  flag: z.enum(["low", "normal", "high", "abnormal"]).nullable(),
  confidence: z.enum(["high", "needs_review"]),
  result_date: isoDate.nullable(),
}).refine((r) => r.value_numeric !== null || (r.value_text ?? "").trim() !== "", "A value is required");

const ConfirmInput = z.object({
  memberId: z.string().uuid(),
  acknowledgeIdentity: z.boolean(),
  documentType: z.enum(DOCUMENT_TYPE_CODES as [string, ...string[]]),
  title: z.string().trim().min(1).max(120),
  documentDate: isoDate.nullable(),
  provider: z.string().trim().max(120).nullable(),
  results: z.array(ResultInput).max(500),
  ...DoctorInput,
  requestedExams: z.array(RequestedExamInput).max(100).optional(),
  // The exams still to do that the uploader saw this result reports, and left
  // ticked. Left out when that wasn't checked before saving.
  completes: z.object({ examIds: z.array(z.string().uuid()).max(100), reminderIds: z.array(z.string().uuid()).max(100) }).optional(),
});

export const maxDuration = 60;

/**
 * Step 7–8: the uploader confirms who the document belongs to. The database
 * re-checks permission and refuses (409) to file under a member whose identity
 * check did not match unless acknowledgeIdentity is true. Once filed, the
 * exams to do that the uploader agreed it reports are marked done. When they
 * weren't checked on the review screen, and for a new exam request (whose
 * results may already be on file), Claude looks after the answer: filing
 * doesn't wait for it.
 */
export const POST = route({ mutates: true }, async ({ supabase, viewer }, request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const input = await readJson(request, parseConfirm);
  // Records are dated by the document itself, never by when it was uploaded.
  if (!input.documentDate) throw new ApiError(400, "Enter the date printed on the document before saving.");
  if (isFutureDate(input.documentDate)) throw new ApiError(400, "The document's date can't be in the future.");
  const [labels] = await Promise.all([categoryLabels(supabase), refreshIdentity(supabase, viewer, id)]);
  const { data, error } = await supabase.rpc("confirm_document", {
    p_document_id: id,
    p_member_id: input.memberId,
    p_identity_acknowledged: input.acknowledgeIdentity,
    p_document_type: input.documentType,
    p_title: input.title,
    p_document_date: input.documentDate,
    p_provider: input.provider || null,
    p_category: categoryForType(input.documentType),
    p_filing_path: buildFilingPath(input.documentType, input.documentDate, labels),
    p_results: input.results,
    p_doctor_name: input.doctorName || null,
    p_specialty: input.specialty ?? null,
    // Exams are kept only for exam requests.
    p_requested_exams: input.documentType === "exam_request" ? (input.requestedExams ?? []) : [],
  });
  throwIfDbError(error);
  if (input.completes && input.documentType !== "exam_request") {
    const { completed, failed } = await completeByResult(supabase, {
      memberId: input.memberId, documentId: id, documentDate: input.documentDate, ...input.completes, automatic: false,
    });
    return json({ filed: data, completed, completionFailed: failed });
  }
  after(async () => {
    await linkExamResults(
      supabase,
      input.documentType === "exam_request"
        ? { memberId: input.memberId, examIds: await requestExamIds(supabase, id) }
        : { memberId: input.memberId, documentIds: [id] },
    );
  });
  return json({ filed: data, completed: [], completionFailed: false });
});

async function requestExamIds(supabase: Parameters<typeof linkExamResults>[0], documentId: string): Promise<string[]> {
  const { data } = await supabase.from("requested_exams").select("id").eq("source_document_id", documentId);
  return (data ?? []).map((e) => e.id);
}

const FIELD_NAMES: Record<string, string> = {
  analyte_name: "test name",
  value_numeric: "value",
  value_text: "value",
  unit: "unit",
  reference_low: "reference range",
  reference_high: "reference range",
  reference_text: "reference range",
  result_date: "date",
  documentDate: "date",
  documentType: "type",
  title: "title",
  provider: "laboratory / provider",
  doctorName: "doctor",
  specialty: "specialty",
  requestedExams: "requested exams",
};

/** Parse the body, saying which result or field is wrong instead of "Invalid request". */
function parseConfirm(value: unknown) {
  const parsed = ConfirmInput.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const [section, index, field] = issue.path;
  if (section === "results" && typeof index === "number") {
    const rows = (value as { results?: { analyte_name?: unknown }[] }).results;
    const name = typeof rows?.[index]?.analyte_name === "string" && rows[index].analyte_name ? `"${rows[index].analyte_name}"` : `number ${index + 1}`;
    const problem = field === undefined
      ? "has no value. Enter its value or remove it"
      : issue.code === "too_big"
        ? `has a ${FIELD_NAMES[String(field)] ?? String(field)} that is too long. Shorten it`
        : `has an invalid ${FIELD_NAMES[String(field)] ?? String(field)}. Correct it`;
    throw new ApiError(400, `Result ${name} ${problem}, then save again.`);
  }
  throw new ApiError(400, `Please check the ${FIELD_NAMES[String(section)] ?? "details"} and save again.`);
}
