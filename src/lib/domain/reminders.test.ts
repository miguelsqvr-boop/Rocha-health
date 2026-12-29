import { describe, expect, it } from "vitest";
import { bookableExams, canAnswerReminder, completeReminder, daysUntil, describeDue, describeRepeat, dueExams, dueNow, dueStatus, REMINDER_TYPE_CODES, reminderFor, reminderFromDocument, reminderSuggestions, requestReminderDetails, type ExamReminder } from "./reminders";
import type { PreventiveItem, PreventiveRule } from "./preventive";

const today = new Date("2026-12-22T15:30:00Z");
const reminder = (patch: Partial<ExamReminder>): ExamReminder => ({
  id: "r", member_id: "m", title: "MRI", exam_type: "mri", due_on: "2027-01-10", repeat_months: null, notes: null, last_done_on: null, done: false, ...patch,
});
const rule = (code: string, title: string) => ({ code, title } as PreventiveRule);
const preventive = (code: string, title: string, dueOn: string | null): PreventiveItem => ({
  rule: rule(code, title), lastDone: dueOn ? "2025-01-01" : null, dueOn, status: dueOn ? "overdue" : "no_record",
});

describe("what a reminder is for", () => {
  it("includes appointments as well as exams, with codes the database accepts", () => {
    expect(REMINDER_TYPE_CODES).toEqual(expect.arrayContaining(["doctor_appointment", "dentist", "blood_test", "mri"]));
    for (const code of REMINDER_TYPE_CODES) expect(code).toMatch(/^[a-z_]{1,40}$/);
    expect(reminderSuggestions([])[0]).toEqual({ title: "Doctor's appointment", exam_type: "doctor_appointment" });
  });

  it("starts from a filed document", () => {
    expect(reminderFromDocument("blood_test", "Hemograma")).toEqual({ title: "Hemograma", exam_type: "blood_test" });
    expect(reminderFromDocument("consultation_note", "Consulta de Cardiologia")).toEqual({ title: "Doctor's appointment", exam_type: "doctor_appointment" });
    expect(reminderFromDocument("genetic_test", null)).toEqual({ title: "Genetic Test", exam_type: "other" });
  });

  it("finds the open reminder of a requested exam, for the same person only", () => {
    const list = [reminder({ id: "a", title: "Ecografia Renal" }), reminder({ id: "b", title: "RM joelho", done: true })];
    expect(reminderFor(list, "m", "ECOGRAFIA RENAL")?.id).toBe("a");
    expect(reminderFor(list, "someone else", "Ecografia renal")).toBeUndefined();
    expect(reminderFor(list, "m", "RM joelho")).toBeUndefined();
  });

  it("keeps a whole request's due date apart from an exam of the same name", () => {
    expect(reminderFor([reminder({ title: "Blood Test requested", request_document_id: "d" })], "m", "Blood Test requested")).toBeUndefined();
  });

  it("names a whole request by its kind of exam and doctor", () => {
    const blood = { exam_type: "blood_test" };
    expect(requestReminderDetails([blood, blood], " Ana Costa ")).toEqual({ title: "Blood test requested by Ana Costa", exam_type: "blood_test" });
    expect(requestReminderDetails([blood, { exam_type: "ecg" }], null)).toEqual({ title: "Exams requested", exam_type: "other" });
  });
});

describe("results that answer a reminder", () => {
  const set = { due_on: "2027-01-10", repeat_months: null, last_done_on: null, created_at: "2026-09-01T10:00:00Z", exam_type: "mri" };
  const mri = (date: string | null) => ({ document_type: "mri", document_date: date });

  it("takes one done when due, up to two months early, or late", () => {
    for (const date of ["2026-11-11", "2027-01-10", "2027-06-01"]) expect(canAnswerReminder(set, mri(date))).toBe(true);
    for (const date of ["2026-11-10", "2025-01-10", null]) expect(canAnswerReminder(set, mri(date))).toBe(false);
  });
  it("needs a document that reports that kind of exam; appointments have none", () => {
    expect(canAnswerReminder(set, { document_type: "ultrasound", document_date: "2027-01-10" })).toBe(false);
    expect(canAnswerReminder({ ...set, exam_type: "doctor_appointment" }, { document_type: "other", document_date: "2027-01-10" })).toBe(false);
  });
  it("leaves the next one, set while filing this result, alone", () => {
    const next = { ...set, exam_type: "blood_test", due_on: "2027-01-22", created_at: "2026-12-22T15:30:00Z" };
    expect(canAnswerReminder(next, { document_type: "blood_test", document_date: "2026-12-20" })).toBe(false);
    expect(canAnswerReminder(next, { document_type: "blood_test", document_date: "2027-01-20" })).toBe(true);
    // Already overdue when it was set: an earlier result can still be the one.
    expect(canAnswerReminder({ ...next, due_on: "2026-12-01" }, { document_type: "blood_test", document_date: "2026-12-20" })).toBe(true);
  });
  it("doesn't count one result twice for a repeating reminder", () => {
    const monthly = { ...set, exam_type: "blood_test", repeat_months: 1, last_done_on: "2026-12-10" };
    const blood = (document_date: string) => ({ document_type: "blood_test", document_date });
    expect(canAnswerReminder(monthly, blood("2026-12-10"))).toBe(false);
    expect(canAnswerReminder(monthly, blood("2026-12-15"))).toBe(false);
    expect(canAnswerReminder(monthly, blood("2027-01-05"))).toBe(true);
  });
});

describe("exam reminders", () => {
  it("counts whole days, whatever the time of day", () => {
    expect(daysUntil("2026-12-22", today)).toBe(0);
    expect(daysUntil("2026-12-23", today)).toBe(1);
    expect(daysUntil("2026-12-21", today)).toBe(-1);
  });

  it("is due from two months before the date, and overdue from the day after it", () => {
    expect(dueStatus("2026-12-21", today)).toBe("overdue");
    expect(dueStatus("2026-12-22", today)).toBe("due_soon");
    expect(dueStatus("2027-02-20", today)).toBe("due_soon");
    expect(dueStatus("2027-02-21", today)).toBe("later");
  });

  it("brings reminders, preventive care and bookings together, soonest first", () => {
    const items = dueExams({
      today,
      reminders: [reminder({}), reminder({ id: "far", title: "Colonoscopy", due_on: "2028-05-01" }), reminder({ id: "old", done: true, last_done_on: "2026-01-01" })],
      preventive: [preventive("eye_exam", "Eye exam", "2026-12-01"), preventive("dental_checkup", "Dental check-up", null)],
      requestedExams: [
        { id: "e1", exam_name: "Ecocardiograma", status: "scheduled", event_date: "2026-12-28", event_time: "10:30:00", place: "CUF" },
        { id: "e2", exam_name: "Holter", status: "to_do", event_date: null, event_time: null, place: null },
        { id: "e3", exam_name: "ECG", status: "done", event_date: "2026-12-20", event_time: null, place: null },
      ],
    });
    expect(items.map((i) => [i.kind, i.title, i.status])).toEqual([
      ["preventive", "Eye exam", "overdue"],
      ["booked", "Ecocardiograma", "due_soon"],
      ["reminder", "MRI", "due_soon"],
      ["reminder", "Colonoscopy", "later"],
    ]);
    expect(dueNow(items)).toHaveLength(3);
  });

  it("lists lab tests of one request booked together as one appointment", () => {
    const booked = (id: string, exam_name: string, exam_type: string, event_date = "2026-12-28") => ({ id, exam_name, exam_type, body_site: null, status: "scheduled", event_date, event_time: null, place: "CUF" });
    const requests = [
      { requested_exams: [booked("1", "TSH", "blood_test"), booked("2", "Urina II", "urine_test"), booked("3", "Ferritina", "blood_test", "2026-12-30"), booked("4", "Ecografia", "ultrasound")] },
      { requested_exams: [booked("5", "TSH", "blood_test")] },
    ];
    expect(bookableExams(requests).map((e) => [e.exam_name, e.event_date])).toEqual([
      ["Lab tests (2)", "2026-12-28"], ["Ferritina", "2026-12-30"], ["Ecografia", "2026-12-28"], ["TSH", "2026-12-28"],
    ]);
  });

  it("says when in plain words", () => {
    const say = (dueOn: string, kind: "reminder" | "booked" = "reminder") => describeDue({ kind, dueOn }, today);
    expect(say("2026-12-22")).toBe("Due today");
    expect(say("2026-12-23")).toBe("Due in 1 day");
    expect(say("2027-06-22")).toBe("Due in 6 months");
    expect(say("2029-12-22")).toBe("Due in 3 years");
    expect(say("2026-12-19")).toBe("3 days overdue");
    expect(say("2026-12-23", "booked")).toBe("Tomorrow");
    expect(say("2026-12-20", "booked")).toBe("Was 2 days ago");
    expect([null, 1, 6, 12, 24].map(describeRepeat)).toEqual([null, "every month", "every 6 months", "every year", "every 2 years"]);
  });

  it("closes a one-off when done, and sets the next date of a repeating one", () => {
    expect(completeReminder(reminder({}), "2026-12-20")).toEqual({ last_done_on: "2026-12-20", due_on: "2027-01-10", done: true });
    // Counted from the day it was done, not the day it was due; month ends are kept.
    expect(completeReminder(reminder({ repeat_months: 6 }), "2026-08-31")).toEqual({ last_done_on: "2026-08-31", due_on: "2027-02-28", done: false });
  });
});
