import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/auth/viewer";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { familyDueExams, familySnapshot } from "@/lib/data/family";
import { examRequests } from "@/lib/data/queries";
import { reminderSuggestions } from "@/lib/domain/reminders";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { AddReminder } from "@/components/client/ReminderForms";
import { DueExamList } from "@/components/member/DueExams";

export const metadata: Metadata = { title: "Reminders & Due Dates" };

/** When everyone's exams are due, by date. */
export default async function FamilyRemindersPage({ searchParams }: { searchParams: Promise<{ add?: string }> }) {
  await requireSuperAdmin();
  const { add } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const [snapshots, requests] = await Promise.all([familySnapshot(supabase), examRequests(supabase)]);
  const rows = familyDueExams(snapshots);
  const due = rows.filter((r) => r.item.status !== "later");
  const later = rows.filter((r) => r.item.status === "later");

  return (
    <>
      <PageHeader
        title="Reminders & Due Dates"
        subtitle="When everyone's exams, lab tests and appointments are due, soonest first: the dates you set, booked exams, and preventive care worked out from the records."
      />
      <div className="space-y-4">
        <Card title="Say when an exam, lab test or doctor's appointment is due">
          <AddReminder
            startOpen={Boolean(add)}
            people={snapshots.map(({ member }) => ({ id: member.id, display_name: member.display_name }))}
            suggestions={reminderSuggestions(requests.flatMap((r) => r.requested_exams))}
          />
        </Card>
        <Card title={`Due now (${due.length})`}>
          {due.length === 0 ? <EmptyState title="Nothing due in the next two months" /> : <DueExamList rows={due} showPerson canUpdate />}
        </Card>
        {later.length > 0 && <Card title={`Coming up (${later.length})`}><DueExamList rows={later} showPerson canUpdate /></Card>}
      </div>
    </>
  );
}
