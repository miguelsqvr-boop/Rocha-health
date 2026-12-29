import Link from "next/link";
import { memberPage } from "@/lib/member-page";
import {
  examReminders, examRequests, listPreventiveRules, memberDocuments, memberPreventiveCompletions, memberResults, memberTimeline, memberWellness, unreadNotifications,
} from "@/lib/data/queries";
import { LAB_DOMAINS, fitnessStatus, labDomainStatus, needsAttention, sleepStatus } from "@/lib/domain/health-summary";
import { preventiveItems } from "@/lib/domain/preventive";
import { dueExams, dueNow, reminderSuggestions } from "@/lib/domain/reminders";
import { formatDate } from "@/lib/format";
import { Badge, Card, EmptyState, StatusPill } from "@/components/ui";
import { NeedsAttention } from "@/components/member/NeedsAttention";
import { DueExamList } from "@/components/member/DueExams";
import { AddReminder } from "@/components/client/ReminderForms";
import { PendingExamCheck } from "@/components/client/PendingExams";
import { pendingCheck } from "@/lib/documents/pending-check";
import { ExamStatusBadge } from "@/components/client/ExamProgress";
import { describeProgress, examItems } from "@/lib/domain/exams";

export default async function MemberOverview({ params }: { params: Promise<{ memberId: string }> }) {
  const { subject, supabase, ownView, canWrite } = await memberPage(params);
  const [results, wellness, docs, rules, completions, timeline, notifications, requests, reminders] = await Promise.all([
    memberResults(supabase, subject.id),
    memberWellness(supabase, subject.id, 60),
    memberDocuments(supabase, subject.id),
    listPreventiveRules(supabase),
    memberPreventiveCompletions(supabase, subject.id),
    memberTimeline(supabase, subject.id, 8),
    ownView ? unreadNotifications(supabase, subject.id) : Promise.resolve([]),
    examRequests(supabase, subject.id),
    examReminders(supabase, subject.id),
  ]);
  // Requested exams not done yet (a request's lab tests are one): booked ones first (soonest first), then the oldest requests.
  const openExams = requests
    .flatMap((r) => examItems(r.requested_exams).filter((item) => item.status !== "done").map((item) => ({
      ...item.exams.find((e) => e.status === item.status)!, exam_name: item.name, request: r,
    })))
    .sort((a, b) =>
      (a.status === "scheduled" ? 0 : 1) - (b.status === "scheduled" ? 0 : 1) ||
      (a.status === "scheduled" ? (a.event_date ?? "").localeCompare(b.event_date ?? "") : (a.request.document_date ?? "").localeCompare(b.request.document_date ?? "")));
  const points = results.map((r) => ({
    biomarker_code: r.biomarker?.code ?? null, analyte_name: r.analyte_name, category: r.biomarker?.category ?? null,
    result_date: r.result_date, value: r.value_numeric, low: r.reference_low, high: r.reference_high,
  }));
  const attention = needsAttention(results);
  const due = preventiveItems({
    member: subject, rules, documents: docs,
    results: points.map((p) => ({ biomarker_code: p.biomarker_code, result_date: p.result_date })),
    completions,
  }).filter((i) => i.status !== "up_to_date");
  // Booked exams and preventive care have their own cards below.
  const ownReminders = dueExams({ reminders, preventive: [], requestedExams: [] });
  const dueReminders = dueNow(ownReminders);
  const shownReminders = dueReminders.length > 0 ? dueReminders : ownReminders.slice(0, 3);
  const check = canWrite ? pendingCheck(subject.id, { requests, reminders, documents: docs }) : null;
  const base = `/m/${subject.id}`;

  return (
    <div className="space-y-4">
      {notifications.filter((n) => !n.read_at).length > 0 && (
        <Card title="New in your records">
          <ul className="space-y-1 text-sm">
            {notifications.filter((n) => !n.read_at).slice(0, 5).map((n) => (
              <li key={n.id}><Link href={n.link ?? base} className="text-ink hover:text-accent">{n.title}</Link> <span className="text-xs text-ink-2">· {formatDate(n.created_at)}</span></li>
            ))}
          </ul>
        </Card>
      )}
      {results.length > 0 && <NeedsAttention items={attention} memberId={subject.id} />}
      {(canWrite || shownReminders.length > 0) && (
        <Card title={dueReminders.length > 0 ? `Due now (${dueReminders.length})` : "Exams & appointments due"} action={<Link href={`${base}/reminders`} className="tap text-sm text-accent">All reminders</Link>}>
          {dueReminders.length === 0 && (
            <p className="mb-2 text-sm text-ink-2">No reminders due in the next two months.{shownReminders.length > 0 && " Coming up:"}</p>
          )}
          {shownReminders.length > 0 && <DueExamList rows={shownReminders.map((item) => ({ item, member: subject }))} canUpdate={canWrite} />}
          {canWrite && (
            <div className="mt-3">
              <AddReminder people={[{ id: subject.id, display_name: subject.display_name }]} suggestions={reminderSuggestions(requests.flatMap((r) => r.requested_exams))} />
            </div>
          )}
        </Card>
      )}
      {canWrite && <PendingExamCheck checks={check ? [check] : []} />}
      {openExams.length > 0 && (
        <Card
          title={`Exams to do (${openExams.length})`}
          action={<Link href={`${base}/exam-requests?status=to_do`} className="tap text-sm text-accent">Exam requests</Link>}
        >
          <ul className="divide-y divide-border text-sm">
            {openExams.slice(0, 6).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
                <ExamStatusBadge status={e.status} />
                <span className="text-ink">{e.exam_name}</span>
                <span className="ml-auto text-xs text-ink-2">
                  {e.status === "scheduled"
                    ? describeProgress(e, { withStatus: false })
                    : `Requested ${formatDate(e.request.document_date)}${e.request.doctor_name ? ` by ${e.request.doctor_name}` : ""}`}
                </span>
              </li>
            ))}
          </ul>
          {openExams.length > 6 && <p className="mt-2 text-xs text-ink-2">and {openExams.length - 6} more</p>}
        </Card>
      )}
      <Card title="Health areas">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {LAB_DOMAINS.map((d) => (
            <div key={d.code} className="flex items-center justify-between gap-2">
              <dt className="text-sm text-ink-2">{d.label}</dt>
              <dd><StatusPill status={labDomainStatus(points.filter((p) => p.category === d.code))} /></dd>
            </div>
          ))}
          <div className="flex items-center justify-between gap-2"><dt className="text-sm text-ink-2">Sleep</dt><dd><StatusPill status={sleepStatus(wellness)} /></dd></div>
          <div className="flex items-center justify-between gap-2"><dt className="text-sm text-ink-2">Fitness</dt><dd><StatusPill status={fitnessStatus(wellness)} /></dd></div>
        </dl>
        <p className="mt-4 text-xs text-muted">Based on lab reference ranges and your own previous results. Not a diagnosis.</p>
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Preventive care" className="lg:col-span-2" action={<Link href={`${base}/preventive-care`} className="tap text-sm text-accent">See all</Link>}>
          {due.length === 0 ? <EmptyState title="All up to date" /> : (
            <ul className="divide-y divide-border text-sm">
              {due.slice(0, 6).map((i) => (
                <li key={i.rule.code} className="flex items-center gap-3 py-2">
                  <span className="text-ink">{i.rule.title}</span>
                  <span className="ml-auto">
                    {i.status === "overdue" && <Badge tone="serious">Overdue · {formatDate(i.dueOn)}</Badge>}
                    {i.status === "due_soon" && <Badge tone="warning">Due {formatDate(i.dueOn)}</Badge>}
                    {i.status === "no_record" && <Badge>No record yet</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Timeline" className="lg:col-span-2" action={<Link href={`${base}/records`} className="tap text-sm text-accent">Health records</Link>}>
          {timeline.length === 0 ? <EmptyState title="No records yet" /> : (
            <ol className="relative space-y-3 border-l border-border pl-4">
              {timeline.map((e) => (
                <li key={`${e.kind}-${e.ref_id}`} className="text-sm">
                  <span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border-2 border-surface bg-accent" aria-hidden />
                  <p className="text-ink">{e.title}{e.detail && <span className="text-ink-2"> · {e.detail}</span>}</p>
                  <p className="text-xs text-ink-2">{formatDate(e.event_date)} · {String(e.kind).replace(/_/g, " ")}</p>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}
