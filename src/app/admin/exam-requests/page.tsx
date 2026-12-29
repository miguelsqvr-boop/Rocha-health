import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/auth/viewer";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { examReminders, examRequests, listMembers, resultDocuments } from "@/lib/data/queries";
import { ButtonLink, PageHeader } from "@/components/ui";
import { PendingExamCheck } from "@/components/client/PendingExams";
import { pendingCheck } from "@/lib/documents/pending-check";
import { ExamRequestsBoard, type ExamRequestParams } from "@/components/member/ExamRequestsBoard";

export const metadata: Metadata = { title: "Exam Requests" };

/** Every exam request in the family, organised by date, specialty, doctor or type of exam. */
export default async function FamilyExamRequestsPage({ searchParams }: { searchParams: Promise<ExamRequestParams> }) {
  const viewer = await requireSuperAdmin();
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const [requests, members, results, reminders] = await Promise.all([
    examRequests(supabase), listMembers(supabase), resultDocuments(supabase), examReminders(supabase),
  ]);

  const checks = viewer.viewAs ? [] : members.flatMap((m) => {
    const check = pendingCheck(m.id, { requests, reminders, documents: results });
    return check ? [{ ...check, person: m.display_name }] : [];
  });

  return (
    <>
      <PageHeader
        title="Exam Requests"
        subtitle="Exams the family's doctors have asked for. Upload a request and it is read, filed under the person it names and listed here."
        actions={<ButtonLink href="/admin/upload">+ Upload exam request</ButtonLink>}
      />
      <div className="mb-4 empty:hidden"><PendingExamCheck checks={checks} /></div>
      <ExamRequestsBoard
        requests={requests}
        basePath="/admin/exam-requests"
        params={params}
        members={members.map((m) => ({ id: m.id, display_name: m.display_name, avatar_color: m.avatar_color }))}
        canEdit
        canUpdate={() => !viewer.viewAs}
        results={results}
        reminders={reminders}
      />
    </>
  );
}
