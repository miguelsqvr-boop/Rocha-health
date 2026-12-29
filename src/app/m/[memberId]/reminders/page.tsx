import { memberPage } from "@/lib/member-page";
import {
  examReminders, examRequests, listPreventiveRules, memberDocuments, memberPreventiveCompletions, memberResults,
} from "@/lib/data/queries";
import { preventiveItems } from "@/lib/domain/preventive";
import { bookableExams, dueExams, dueNow, reminderSuggestions } from "@/lib/domain/reminders";
import { formatDate } from "@/lib/format";
import { Card, EmptyState } from "@/components/ui";
import { AddReminder, ReminderActions } from "@/components/client/ReminderForms";
import { PendingExamCheck } from "@/components/client/PendingExams";
import { pendingCheck } from "@/lib/documents/pending-check";
import { DueExamList } from "@/components/member/DueExams";

/** When this person's exams are due: due now, coming up, and done. */
export default async function RemindersPage({ params }: { params: Promise<{ memberId: string }> }) {
  const { subject, supabase, canWrite } = await memberPage(params);
  const [reminders, requests, rules, documents, results, completions] = await Promise.all([
    examReminders(supabase, subject.id), examRequests(supabase, subject.id), listPreventiveRules(supabase),
    memberDocuments(supabase, subject.id), memberResults(supabase, subject.id), memberPreventiveCompletions(supabase, subject.id),
  ]);
  const requestedExams = requests.flatMap((r) => r.requested_exams);
  const items = dueExams({
    reminders,
    requestedExams: bookableExams(requests),
    preventive: preventiveItems({
      member: subject, rules, documents, completions,
      results: results.map((r) => ({ biomarker_code: r.biomarker?.code ?? null, result_date: r.result_date })),
    }),
  });
  const check = canWrite ? pendingCheck(subject.id, { requests, reminders, documents }) : null;
  const rows = (list: typeof items) => list.map((item) => ({ item, member: subject }));
  const due = dueNow(items);
  const later = items.filter((i) => i.status === "later");
  const done = reminders.filter((r) => r.done).sort((a, b) => (b.last_done_on ?? "").localeCompare(a.last_done_on ?? ""));

  return (
    <div className="space-y-4">
      <Card title="Reminders & Due Dates">
        <p className="mb-3 text-sm text-ink-2">
          Say when an exam, lab test or doctor&apos;s appointment is due and it appears here, and on the Overview from two months before. Booked exams and preventive care with a
          due date are included.
        </p>
        {canWrite && <AddReminder people={[{ id: subject.id, display_name: subject.display_name }]} suggestions={reminderSuggestions(requestedExams)} />}
      </Card>
      {canWrite && <PendingExamCheck checks={check ? [check] : []} />}
      <Card title={`Due now (${due.length})`}>
        {due.length === 0 ? <EmptyState title="Nothing due in the next two months" /> : <DueExamList rows={rows(due)} canUpdate={canWrite} />}
      </Card>
      {later.length > 0 && <Card title={`Coming up (${later.length})`}><DueExamList rows={rows(later)} canUpdate={canWrite} /></Card>}
      {done.length > 0 && (
        <Card title={`Done (${done.length})`}>
          <ul className="divide-y divide-border text-sm">
            {done.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="text-ink">{r.title}</span>
                <span className="text-xs text-ink-2">Done {formatDate(r.last_done_on)}</span>
                {canWrite && <ReminderActions reminder={r} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
