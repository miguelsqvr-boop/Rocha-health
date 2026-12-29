import { createHash } from "node:crypto";
import type { ExamRequestRow, ResultDocumentRow } from "@/lib/data/types";
import type { ExamReminder } from "@/lib/domain/reminders";

/** Raised when what counts as a match changes, so everything is compared once more. */
const RULES = 2;

export interface PendingCheck {
  memberId: string;
  /** Changes whenever there is something new to compare. */
  key: string;
}

/**
 * What a page that lists a person's exams to do needs to look for their
 * results: null when nothing is pending or nothing could be a result. The key
 * is a hash of what would be compared, so the same records are only checked
 * once (the browser remembers the key, never the records).
 */
export function pendingCheck(
  memberId: string,
  records: {
    requests: Pick<ExamRequestRow, "member_id" | "document_date" | "requested_exams">[];
    reminders: Pick<ExamReminder, "id" | "member_id" | "title" | "exam_type" | "due_on" | "done" | "request_document_id">[];
    documents: (Pick<ResultDocumentRow, "id" | "document_type" | "document_date"> & { member_id: string | null })[];
  },
): PendingCheck | null {
  const open = [
    ...records.requests.filter((r) => r.member_id === memberId).flatMap((r) =>
      r.requested_exams.filter((e) => e.status !== "done").map((e) => [e.id, e.exam_name, e.exam_type, e.body_site, r.document_date].join("|"))),
    ...records.reminders.filter((r) => r.member_id === memberId && !r.done && !r.request_document_id).map((r) => [r.id, r.title, r.exam_type, r.due_on].join("|")),
  ];
  const results = records.documents
    .filter((d) => d.member_id === memberId && d.document_date && d.document_type !== "exam_request")
    .map((d) => [d.id, d.document_type, d.document_date].join("|"));
  if (open.length === 0 || results.length === 0) return null;
  const key = createHash("sha256").update(JSON.stringify([RULES, open.sort(), results.sort()])).digest("hex").slice(0, 32);
  return { memberId, key };
}
