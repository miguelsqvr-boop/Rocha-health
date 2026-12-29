import { z } from "zod";
import { ApiError, json, readJson, route } from "@/lib/api";
import { examsReportedBy } from "@/lib/documents/exam-results";
import { loadDocument } from "@/lib/documents/pipeline";
import { DOCUMENT_TYPE_CODES } from "@/lib/domain/taxonomy";
import { env } from "@/lib/env";
import { calendarDate } from "@/lib/validation";

export const maxDuration = 60;

// As they stand on the review screen, where they can still be corrected.
const Input = z.object({
  memberId: z.string().uuid(),
  documentType: z.enum(DOCUMENT_TYPE_CODES as [string, ...string[]]),
  documentDate: calendarDate,
});

/**
 * The person's exams still to do that a result under review reports. Changes
 * nothing: the ones the uploader keeps ticked are marked done when it is
 * saved. Exams and reminders are read through RLS.
 */
export const POST = route({ mutates: true }, async ({ supabase }, request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const input = await readJson(request, (v) => Input.parse(v));
  if (!env.anthropicConfigured()) throw new ApiError(503, "Claude isn't set up, so exams to do can't be checked.");
  const doc = await loadDocument(supabase, id);
  if (doc.status === "filed") throw new ApiError(409, "This document has already been filed.");
  const exams = await examsReportedBy(supabase, input.memberId, {
    id: doc.id,
    document_type: input.documentType,
    title: doc.title,
    document_date: input.documentDate,
    provider: doc.provider,
    summary: doc.extraction?.summary ?? null,
    tests: (doc.extraction?.results ?? []).map((r) => r.analyte_name),
  });
  return json({ exams });
});
