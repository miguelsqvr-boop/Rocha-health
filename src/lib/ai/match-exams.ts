import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";
import { formatDate } from "@/lib/format";
import { examTypeLabel } from "@/lib/domain/exams";
import { documentTypeInfo } from "@/lib/domain/taxonomy";

export const MATCH_MODEL = "claude-opus-5-5";

const MatchSchema = z.object({
  matches: z.array(z.object({
    exam: z.string().describe("Exam label, e.g. E1"),
    document: z.string().describe("Document label, e.g. D2"),
    certain: z.boolean().describe("true when the document clearly reports that exam; false when it probably does and a person should confirm"),
    missing: z.array(z.string()).describe("For a prescription of several lab tests: the tests, named exactly as listed, that the document doesn't report. Empty for any other exam"),
  })).describe("Only pairs where the document clearly or probably reports that requested exam"),
});

export interface ExamToMatch {
  id: string;
  name: string;
  exam_types: string[];
  /** The lab tests of one prescription, matched as a whole. */
  tests?: string[];
  body_site: string | null;
  requested_on: string | null;
  doctor: string | null;
  /** Set for a reminder the family made ("blood test every 6 months") instead of a doctor's request. */
  due_on?: string;
}

export interface DocumentToMatch {
  id: string;
  document_type: string | null;
  title: string | null;
  document_date: string | null;
  provider: string | null;
  summary: string | null;
  /** Test names reported, for lab documents. */
  tests: string[];
}

export interface ExamMatch {
  examId: string;
  documentId: string;
  certain: boolean;
  /** Tests of a prescription that the document doesn't report. */
  missing: string[];
}

const SYSTEM = `You match exams a doctor requested with the documents that report their results, in one person's private health record.

For each requested exam, decide which of the listed documents, if any, is its result: the report of that same exam (same kind of test and, for imaging, the same body area). A lab report is the result of each requested analysis it contains: "Hemograma" or "Hemograma completo" is reported by blood count values (haemoglobin, leukocytes, platelets), "Perfil lipídico" by cholesterol and triglycerides, and so on. Names may be in Portuguese or English. One report can be the result of several requested exams: a pelvic and prostate ultrasound ("ecografia pélvica e prostática", "ecografia vesico-prostática") is the result of a requested pelvic ultrasound and of a requested prostate ultrasound.

Some entries are reminders the family wrote themselves, marked "reminder, due …". Their names can be loose: "Blood test" or "Análises de rotina" is reported by any general blood test, "Annual ECG" by an ECG. One that names a specific test, body area or condition needs a document that reports exactly that.

An entry marked "one prescription of N lab tests" is a single thing to do: match it as a whole with the lab report that looks like its result, one that reports all, most or a distinct part of its tests (blood and urine can come in separate reports). A report that only shares a few common tests with a long list, such as a blood count, isn't its result. A test counts as reported when its values are there under any name, Portuguese or English: "Hemograma com plaquetas" by haemoglobin, leukocytes and platelets, "VS" by erythrocyte sedimentation rate, "Uricémia" by uric acid. List the tests the document doesn't report in missing, and set certain to true when it clearly is the result of that prescription, even if some are missing.

Set certain to true only when the document clearly reports that exam: it is then marked as done. Set it to false when it probably is the same exam but something differs or is missing (the route, such as suprapubic or transrectal; the technique; a vague title; only part of what was asked): the person is then asked. Leave out exams the document doesn't report, such as another body area or another analysis. Only use the pairs offered.`;

/**
 * Which documents report which requested exams, among the pairs allowed (by
 * type and date). Only names, types, dates and test names are sent, for this
 * request only.
 */
export async function matchExamsToResults(input: {
  exams: ExamToMatch[];
  documents: DocumentToMatch[];
  allowed: { examId: string; documentId: string }[];
}): Promise<ExamMatch[]> {
  const examLabel = new Map(input.exams.map((e, i) => [e.id, `E${i + 1}`]));
  const docLabel = new Map(input.documents.map((d, i) => [d.id, `D${i + 1}`]));
  const allowed = new Set(input.allowed.map((p) => `${examLabel.get(p.examId)}|${docLabel.get(p.documentId)}`));

  const lines = [
    "Requested exams:",
    ...input.exams.map((e) => `${examLabel.get(e.id)}: ${e.tests ? `one prescription of ${e.tests.length} lab tests: ${e.tests.join("; ")}` : `${e.name}${e.body_site ? ` (${e.body_site})` : ""}`} — ${e.exam_types.map(examTypeLabel).join(", ")}; ${e.due_on ? `reminder, due ${formatDate(e.due_on)}` : `requested ${formatDate(e.requested_on)}${e.doctor ? ` by ${e.doctor}` : ""}`}`),
    "",
    "Documents:",
    ...input.documents.map((d) => [
      `${docLabel.get(d.id)}: ${d.title ?? documentTypeInfo(d.document_type).label} — ${documentTypeInfo(d.document_type).label}, ${formatDate(d.document_date)}${d.provider ? `, ${d.provider}` : ""}`,
      d.summary ? `   Summary: ${d.summary}` : null,
      d.tests.length ? `   Tests reported: ${d.tests.slice(0, 200).join("; ")}` : null,
    ].filter(Boolean).join("\n")),
    "",
    "Documents you may pair each exam with:",
    ...input.exams.map((e) => `${examLabel.get(e.id)}: ${input.allowed.filter((p) => p.examId === e.id).map((p) => docLabel.get(p.documentId)).join(", ")}`),
  ];

  const client = new Anthropic();
  const message = await client.beta.messages.parse({
    model: MATCH_MODEL,
    // Thinking counts towards this: too low, and the answer is cut off.
    max_tokens: 16_000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(MatchSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: lines.join("\n") }],
  });
  // Never taken for "no matches": the caller says it couldn't be checked.
  if (!message.parsed_output) throw new Error(`Matching exams gave no answer (${message.stop_reason})`);
  const examByLabel = new Map([...examLabel].map(([id, label]) => [label, id]));
  const docByLabel = new Map([...docLabel].map(([id, label]) => [label, id]));
  const several = new Set(input.exams.filter((e) => e.tests).map((e) => e.id));
  return message.parsed_output.matches
    .filter((m) => allowed.has(`${m.exam}|${m.document}`))
    .map((m) => {
      const examId = examByLabel.get(m.exam)!;
      return { examId, documentId: docByLabel.get(m.document)!, certain: m.certain, missing: several.has(examId) ? m.missing : [] };
    });
}
