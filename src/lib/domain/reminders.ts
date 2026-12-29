// Exam reminders: what is due for a person, and when. Brings together the
// reminders the family sets ("MRI in March", "blood test every 6 months"),
// preventive care (due dates worked out from the records) and booked
// requested exams.

import { canReport, EXAM_GROUPS, EXAM_TYPES, examItemName, examItems, isExamType } from "./exams";
import { normalizeText } from "./names";
import { addMonths, DUE_SOON_DAYS, type PreventiveItem } from "./preventive";
import { documentTypeInfo } from "./taxonomy";

/** What a reminder can be for: an appointment, or any exam or lab test. */
export const REMINDER_GROUPS = { appointment: "Appointments", ...EXAM_GROUPS } as const;
export const REMINDER_TYPES: Record<string, { label: string; group: keyof typeof REMINDER_GROUPS }> = {
  doctor_appointment: { label: "Doctor's appointment", group: "appointment" },
  dentist: { label: "Dentist", group: "appointment" },
  vaccination: { label: "Vaccination", group: "appointment" },
  ...EXAM_TYPES,
};
export const REMINDER_TYPE_CODES = Object.keys(REMINDER_TYPES);

export function reminderTypeLabel(code: string): string {
  return (REMINDER_TYPES[code] ?? EXAM_TYPES.other).label;
}

export interface ExamReminder {
  id: string;
  member_id: string;
  title: string;
  /** A code from REMINDER_TYPES. */
  exam_type: string;
  due_on: string;
  /** Null: a one-off. */
  repeat_months: number | null;
  notes: string | null;
  last_done_on: string | null;
  /** A one-off that was done. */
  done: boolean;
  /** The exam request it is the due date of, for all its exams together. */
  request_document_id?: string | null;
}

export type DueStatus = "overdue" | "due_soon" | "later";

interface DueBase {
  key: string;
  title: string;
  dueOn: string;
  status: DueStatus;
}

export type DueExam =
  | (DueBase & { kind: "reminder"; reminder: ExamReminder })
  | (DueBase & { kind: "preventive"; lastDone: string | null })
  | (DueBase & { kind: "booked"; time: string | null; place: string | null });

export interface BookableExam {
  id: string;
  exam_name: string;
  status: string;
  event_date: string | null;
  event_time: string | null;
  place: string | null;
}

/** The exams of these requests as appointments: lab tests of a request booked together are one. */
export function bookableExams(requests: { requested_exams: (BookableExam & { exam_type: string; body_site: string | null })[] }[]): BookableExam[] {
  return requests.flatMap((r) => examItems(r.requested_exams).flatMap((item) => {
    const visits = new Map<string, typeof item.exams>();
    for (const e of item.exams) {
      const key = [e.status, e.event_date, e.event_time, e.place].join("|");
      visits.set(key, [...(visits.get(key) ?? []), e]);
    }
    return [...visits.values()].map((exams) => ({ ...exams[0], exam_name: examItemName(exams) }));
  }));
}

export interface DueExamsInput {
  reminders: ExamReminder[];
  preventive: PreventiveItem[];
  requestedExams: BookableExam[];
  today?: Date;
}

const DAY = 86_400_000;
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** Days from today until a date; negative once it has passed. */
export function daysUntil(dueOn: string, today = new Date()): number {
  return Math.round((Date.parse(`${dueOn}T00:00:00Z`) - Date.parse(`${isoDay(today)}T00:00:00Z`)) / DAY);
}

export function dueStatus(dueOn: string, today = new Date()): DueStatus {
  const days = daysUntil(dueOn, today);
  if (days < 0) return "overdue";
  return days <= DUE_SOON_DAYS ? "due_soon" : "later";
}

/** Everything with a due date still to be done, soonest first. */
export function dueExams({ reminders, preventive, requestedExams, today = new Date() }: DueExamsInput): DueExam[] {
  const items: DueExam[] = [
    ...reminders.filter((r) => !r.done).map((r): DueExam => ({
      kind: "reminder", key: `reminder:${r.id}`, title: r.title, dueOn: r.due_on, status: dueStatus(r.due_on, today), reminder: r,
    })),
    ...preventive.flatMap((p): DueExam[] => (p.dueOn
      ? [{ kind: "preventive", key: `preventive:${p.rule.code}`, title: p.rule.title, dueOn: p.dueOn, status: dueStatus(p.dueOn, today), lastDone: p.lastDone }]
      : [])),
    ...requestedExams.flatMap((e): DueExam[] => (e.status === "scheduled" && e.event_date
      ? [{ kind: "booked", key: `booked:${e.id}`, title: e.exam_name, dueOn: e.event_date, status: dueStatus(e.event_date, today), time: e.event_time, place: e.place }]
      : [])),
  ];
  return items.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.title.localeCompare(b.title));
}

/** The ones to show as due: overdue, or within the next two months. */
export function dueNow(items: DueExam[]): DueExam[] {
  return items.filter((i) => i.status !== "later");
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** "Due today", "Due in 12 days", "3 days overdue". Appointments: "Tomorrow", "Was 3 days ago". */
export function describeDue(item: Pick<DueExam, "kind" | "dueOn">, today = new Date()): string {
  const days = daysUntil(item.dueOn, today);
  const size = Math.abs(days) < 60 ? plural(Math.abs(days), "day")
    : Math.abs(days) < 730 ? plural(Math.round(Math.abs(days) / 30.44), "month")
    : plural(Math.round(Math.abs(days) / 365.25), "year");
  if (item.kind === "booked") {
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    return days > 0 ? `In ${size}` : `Was ${size} ago`;
  }
  if (days === 0) return "Due today";
  return days > 0 ? `Due in ${size}` : `${size} overdue`;
}

export type ReminderCompletion = Pick<ExamReminder, "last_done_on" | "due_on" | "done">;

/** What marking a reminder done changes: a repeating one is due again that long after the day it was done. */
export function completeReminder(reminder: Pick<ExamReminder, "due_on" | "repeat_months">, doneOn: string): ReminderCompletion {
  return reminder.repeat_months
    ? { last_done_on: doneOn, due_on: addMonths(doneOn, reminder.repeat_months), done: false }
    : { last_done_on: doneOn, due_on: reminder.due_on, done: true };
}

export interface ReminderTiming {
  due_on: string;
  repeat_months: number | null;
  last_done_on: string | null;
  /** When the reminder was set. */
  created_at: string;
}

/**
 * Set on or after the day of the result, for a later date: it asks for the
 * next one ("again in 6 months"), so this result isn't what it waits for.
 */
export function isForTheNextOne(reminder: Pick<ReminderTiming, "due_on" | "created_at">, resultDate: string): boolean {
  return reminder.created_at.slice(0, 10) >= resultDate && reminder.due_on > resultDate;
}

/**
 * Whether a document could be what a reminder is waiting for: it reports that
 * kind of exam (appointments have no result), and was done once the reminder
 * was due, or up to two months early (less for one that repeats more often).
 */
export function canAnswerReminder(
  reminder: ReminderTiming & { exam_type: string },
  document: { document_type: string | null; document_date: string | null },
): boolean {
  const date = document.document_date;
  if (!date || !isExamType(reminder.exam_type) || !canReport(document.document_type, reminder.exam_type)) return false;
  if (reminder.last_done_on && date <= reminder.last_done_on) return false;
  if (isForTheNextOne(reminder, date)) return false;
  const early = Math.min(DUE_SOON_DAYS, (reminder.repeat_months ?? 12) * 15);
  return daysUntil(reminder.due_on, new Date(`${date}T00:00:00Z`)) <= early;
}

/** "every 6 months", "every year". */
export function describeRepeat(months: number | null): string | null {
  if (!months) return null;
  if (months % 12 === 0) return months === 12 ? "every year" : `every ${months / 12} years`;
  return months === 1 ? "every month" : `every ${months} months`;
}

/** The open reminder set for an exam of this name, if any (not a whole request's). */
export function reminderFor<R extends Pick<ExamReminder, "member_id" | "title" | "done" | "request_document_id">>(reminders: R[], memberId: string, examName: string): R | undefined {
  const name = normalizeText(examName);
  return reminders.find((r) => !r.done && !r.request_document_id && r.member_id === memberId && normalizeText(r.title) === name);
}

/** What a whole exam request's reminder is called: "Blood test requested by Ana Costa". */
export function requestReminderDetails(exams: { exam_type: string }[], doctorName: string | null): { title: string; exam_type: string } {
  const types = new Set(exams.map((e) => e.exam_type));
  const type = types.size === 1 ? [...types][0] : "other";
  const lab = exams.length > 0 && exams.every((e) => isExamType(e.exam_type) && EXAM_TYPES[e.exam_type].group === "lab");
  const what = type !== "other" ? reminderTypeLabel(type) : lab ? "Lab tests" : "Exams";
  return { title: `${what} requested${doctorName?.trim() ? ` by ${doctorName.trim()}` : ""}`, exam_type: type };
}

const APPOINTMENT_DOCUMENTS: Record<string, string> = {
  consultation_note: "doctor_appointment",
  referral: "doctor_appointment",
  dental_record: "dentist",
  vaccination_record: "vaccination",
};

/** What "due again" means for a filed document: the same exam, or another appointment. */
export function reminderFromDocument(documentType: string | null, title: string | null): { title: string; exam_type: string } {
  const appointment = documentType ? APPOINTMENT_DOCUMENTS[documentType] : undefined;
  if (appointment) return { title: reminderTypeLabel(appointment), exam_type: appointment };
  return {
    title: title?.trim() || documentTypeInfo(documentType).label,
    exam_type: documentType && documentType in EXAM_TYPES ? documentType : "other",
  };
}

/** Names to offer when adding a reminder: common ones, and requested exams still to do. */
export function reminderSuggestions(requested: { exam_name: string; exam_type: string; status: string }[]): { title: string; exam_type: string }[] {
  const common = (["doctor_appointment", "dentist", "blood_test", "ultrasound", "mri", "ecg", "echocardiogram", "mammogram", "endoscopy", "eye_exam"] as const)
    .map((code) => ({ title: reminderTypeLabel(code), exam_type: code as string }));
  const open = requested.filter((e) => e.status === "to_do").map((e) => ({ title: e.exam_name, exam_type: e.exam_type }));
  return [...new Map([...common, ...open].map((s) => [s.title, s])).values()];
}
