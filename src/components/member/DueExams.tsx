import Link from "next/link";
import { examTypeLabel } from "@/lib/domain/exams";
import { describeDue, describeRepeat, type DueExam } from "@/lib/domain/reminders";
import { formatDate } from "@/lib/format";
import { Avatar, Badge } from "@/components/ui";
import { ReminderActions } from "@/components/client/ReminderForms";

export interface DueExamRow {
  item: DueExam;
  member: { id: string; display_name: string; avatar_color: string | null };
}

const TONE = { overdue: "serious", due_soon: "warning", later: "neutral" } as const;

/** Where each kind comes from, and what else is known about it. */
function detail(item: DueExam): string {
  if (item.kind === "booked") return ["Booked", item.time?.slice(0, 5), item.place].filter(Boolean).join(" · ");
  if (item.kind === "preventive") return `Preventive care · last done ${formatDate(item.lastDone)}`;
  const { exam_type, repeat_months, last_done_on, notes } = item.reminder;
  return [
    exam_type !== "other" && examTypeLabel(exam_type) !== item.title && examTypeLabel(exam_type), describeRepeat(repeat_months), last_done_on && `last done ${formatDate(last_done_on)}`, notes && `“${notes}”`,
  ].filter(Boolean).join(" · ");
}

/** Exams with a due date, soonest first: what, when, and what to do about it. */
export function DueExamList({ rows, showPerson = false, canUpdate = false }: { rows: DueExamRow[]; showPerson?: boolean; canUpdate?: boolean }) {
  return (
    <ul className="divide-y divide-border text-sm">
      {rows.map(({ item, member }) => (
        <li key={`${member.id}:${item.key}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
          {showPerson && (
            <Link href={`/m/${member.id}/reminders`} className="flex items-center gap-2 font-medium text-ink hover:text-accent">
              <Avatar name={member.display_name} color={member.avatar_color} size="sm" />{member.display_name}
            </Link>
          )}
          <div className="min-w-0">
            <p className="break-words text-ink">{item.title}</p>
            {detail(item) && <p className="break-words text-xs text-ink-2">{detail(item)}</p>}
          </div>
          <span className="ml-auto flex items-center gap-2">
            <span className="tabular text-xs text-ink-2">{formatDate(item.dueOn)}</span>
            <Badge tone={TONE[item.status]}>{describeDue(item)}</Badge>
          </span>
          {canUpdate && item.kind === "reminder" && <div className="flex basis-full flex-wrap"><ReminderActions reminder={item.reminder} /></div>}
          {canUpdate && item.kind !== "reminder" && (
            <p className="flex basis-full justify-end text-xs">
              <Link href={`/m/${member.id}/${item.kind === "booked" ? "exam-requests?status=scheduled" : "preventive-care"}`} className="tap px-2 text-accent">
                {item.kind === "booked" ? "Update booking" : "Preventive care"}
              </Link>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
