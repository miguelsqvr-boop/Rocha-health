import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const match = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/match-exams", () => ({ matchExamsToResults: match }));
import type { ServerSupabase } from "@/lib/supabase/server";
import { checkPendingExams, completeByChosenResults, keepToDo, linkExamResults, resultsOnFile } from "./exam-results";
import { pendingCheck } from "./pending-check";

type Row = Record<string, unknown>;

/** Just enough of the database: rows filtered by eq, neq, in and not-null. */
function database(tables: Record<string, Row[]>) {
  const rpc = vi.fn(async (name: string, args: { p_exam_ids: string[] }) => {
    for (const e of tables.requested_exams.filter((x) => args.p_exam_ids.includes(x.id as string))) {
      e.updated_at = "2026-12-29T00:00:00Z";
      if (name === "link_exam_results") e.status = "done";
    }
    return { data: args.p_exam_ids.length, error: null };
  });
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    let change: Row | null = null;
    const query = {
      select: () => query, order: () => query, limit: () => query,
      range: (from: number, to: number) => { rows = rows.slice(from, to + 1); return query; },
      update: (c: Row) => { change = c; return query; },
      eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return query; },
      neq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] !== v); return query; },
      in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return query; },
      not: (c: string) => { rows = rows.filter((r) => r[c] != null); return query; },
      then: (done: (v: unknown) => unknown) => {
        if (change) rows.forEach((r) => Object.assign(r, change));
        return Promise.resolve({ data: rows, error: null }).then(done);
      },
    };
    return query;
  };
  return { client: { from, rpc } as unknown as ServerSupabase, rpc };
}

const exam = (id: string, more: Row = {}) => ({
  id, member_id: "m1", source_document_id: "r1", exam_name: `Exam ${id}`, exam_type: "ultrasound", body_site: null, status: "to_do", updated_at: null,
  request: { document_date: "2026-12-01", doctor_name: "Dr. Costa" }, ...more,
});
const report = (id: string, date: string | null, more: Row = {}) => ({
  id, member_id: "m1", status: "filed", document_type: "ultrasound", title: `Report ${id}`, document_date: date, provider: null, summary: null, ...more,
});
/** Claude finds every pair it is offered. */
const findsAll = (certain: boolean) => match.mockImplementation(async (i: { allowed: object[] }) => i.allowed.map((p) => ({ ...p, certain, missing: [] })));

beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", "test"); });
afterEach(() => { match.mockReset(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("exams to do whose result is already in the records", () => {
  it("marks a clear one done", async () => {
    findsAll(true);
    const db = database({ requested_exams: [exam("e1")], documents: [report("d1", "2026-12-10")] });
    const check = await checkPendingExams(db.client, { memberId: "m1" });
    expect(check).toEqual({ linked: [{ exam_name: "Exam e1", document_title: "Report d1", document_date: "2026-12-10" }], suggestions: [], failed: false });
    expect(db.rpc).toHaveBeenCalledWith("link_exam_results", { p_exam_ids: ["e1"], p_document_id: "d1", p_automatic: true });
  });
  it("asks when the result is from before the request, is uncertain, or someone set the exam's progress", async () => {
    const cases = [
      { certain: true, exam: exam("e1"), doc: report("d1", "2026-06-10") },
      { certain: false, exam: exam("e1"), doc: report("d1", "2026-12-10") },
      { certain: true, exam: exam("e1", { updated_at: "2026-12-12T00:00:00Z" }), doc: report("d1", "2026-12-10") },
    ];
    for (const c of cases) {
      findsAll(c.certain);
      const db = database({ requested_exams: [c.exam], documents: [c.doc] });
      const check = await checkPendingExams(db.client, { memberId: "m1" });
      expect(check.linked).toEqual([]);
      expect(check.suggestions).toEqual([{
        kind: "request", id: "e1", ids: ["e1"], missing: [], name: "Exam e1", detail: "Requested 1 Dec 2026 by Dr. Costa",
        document_id: "d1", document_title: "Report d1", document_date: c.doc.document_date,
      }]);
      expect(db.rpc).not.toHaveBeenCalled();
    }
  });
  it("never marks one done on its own after the uploader unticked it", async () => {
    findsAll(true);
    const db = database({ requested_exams: [exam("e1"), exam("booked", { status: "scheduled" })], documents: [report("d1", "2026-12-10")] });
    await keepToDo(db.client, "m1", ["e1", "booked"]);
    expect(db.rpc).toHaveBeenCalledWith("update_requested_exams", expect.objectContaining({ p_exam_ids: ["e1"], p_status: "to_do" }));
    expect((await checkPendingExams(db.client, { memberId: "m1", examIds: ["e1"] })).linked).toEqual([]);
  });
  it("doesn't ask again about a pair answered 'no'", async () => {
    findsAll(false);
    const db = database({ requested_exams: [exam("e1")], documents: [report("d1", "2026-12-10")] });
    expect((await checkPendingExams(db.client, { memberId: "m1", dismissed: ["e1|d1"] })).suggestions).toEqual([]);
    expect(match).not.toHaveBeenCalled();
  });
  it("prefers a sure result to a more recent possible one", async () => {
    match.mockResolvedValue([{ examId: "e1", documentId: "new", certain: false, missing: [] }, { examId: "e1", documentId: "sure", certain: true, missing: [] }]);
    const db = database({ requested_exams: [exam("e1")], documents: [report("new", "2026-12-20"), report("sure", "2026-12-10")] });
    expect((await checkPendingExams(db.client, { memberId: "m1" })).linked.map((l) => l.document_title)).toEqual(["Report sure"]);
  });
  it("fails out loud when asked for, and quietly after filing", async () => {
    match.mockRejectedValue(new Error("busy"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tables = () => ({ requested_exams: [exam("e1")], documents: [report("d1", "2026-12-10")] });
    await expect(checkPendingExams(database(tables()).client, { memberId: "m1" })).rejects.toThrow("busy");
    await expect(linkExamResults(database(tables()).client, { memberId: "m1" })).resolves.toBeUndefined();
  });
  it("shows them while a request is reviewed, by position, changing nothing", async () => {
    match.mockImplementation(async (i: { allowed: { examId: string }[] }) => i.allowed.filter((p) => p.examId === "1").map((p) => ({ ...p, certain: true, missing: [] })));
    const db = database({ documents: [report("d1", "2026-11-28"), report("undated", null)] });
    const exams = ["TSH", "Ecografia prostática"].map((exam_name) => ({ exam_name, exam_type: "ultrasound", body_site: null }));
    expect(await resultsOnFile(db.client, "m1", { date: "2026-12-01", doctor: null, exams })).toEqual([
      { exams: [1], missing: [], document_id: "d1", document_title: "Report d1", document_date: "2026-11-28", sure: true },
    ]);
    expect(db.rpc).not.toHaveBeenCalled();
  });
  it("treats the lab tests of one prescription as one: compared, asked about and marked done together", async () => {
    match.mockImplementation(async (i: { allowed: { examId: string }[] }) => i.allowed.map((p) => ({ ...p, certain: true, missing: p.examId === "lab:r1" ? ["TSH"] : [] })));
    const lab = (id: string, exam_name: string, more: Row = {}) => exam(id, { exam_name, exam_type: "blood_test", ...more });
    const db = database({
      requested_exams: [lab("e1", "Hemograma"), lab("e2", "TSH"), lab("e3", "Urina tipo II", { exam_type: "urine_test" }), exam("e4"), lab("other", "TSH", { source_document_id: "r2" })],
      documents: [report("d1", "2026-12-10", { document_type: "blood_test" })],
    });
    const check = await checkPendingExams(db.client, { memberId: "m1", documentIds: ["d1"] });
    expect(match.mock.calls[0][0].exams.map((e: { tests?: string[]; name: string }) => e.tests ?? e.name)).toEqual([["Hemograma", "TSH", "Urina tipo II"], "TSH"]);
    // Never marked done without asking, however sure; a single test still is.
    expect(check.linked.map((l) => l.exam_name)).toEqual(["TSH"]);
    expect(check.suggestions).toMatchObject([{ id: "lab:r1", ids: ["e1", "e2", "e3"], name: "Lab tests (3)", missing: ["TSH"], document_id: "d1" }]);
    expect(await completeByChosenResults(db.client, "m1", [{ kind: "request", ids: ["e1", "e2", "e3"], documentId: "d1" }])).toEqual({ completed: ["Lab tests (3)"], failed: false });
    expect(db.rpc).toHaveBeenLastCalledWith("link_exam_results", { p_exam_ids: ["e1", "e2", "e3"], p_document_id: "d1", p_automatic: false });
    expect((await checkPendingExams(db.client, { memberId: "m1" })).suggestions).toEqual([]);
  });
  it("only completes a confirmed exam with a document of the same person", async () => {
    const db = database({ requested_exams: [exam("e1"), exam("e2")], documents: [report("d1", "2026-06-10"), report("other", "2026-06-10", { member_id: "m2" })] });
    expect(await completeByChosenResults(db.client, "m1", [{ kind: "request", ids: ["e1"], documentId: "d1" }])).toEqual({ completed: ["Exam e1"], failed: false });
    expect(await completeByChosenResults(db.client, "m1", [{ kind: "request", ids: ["e2"], documentId: "other" }])).toEqual({ completed: [], failed: true });
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("pendingCheck", () => {
  const request = (status: string) => ({ member_id: "m1", document_date: "2026-12-01", requested_exams: [{ id: "e1", exam_name: "A", exam_type: "mri", body_site: null, status }] }) as never;
  const documents = [{ id: "d1", member_id: "m1", document_type: "mri", document_date: "2026-12-02" }];
  it("is only needed with something to do and something to compare", () => {
    expect(pendingCheck("m1", { requests: [request("done")], reminders: [], documents })).toBeNull();
    expect(pendingCheck("m1", { requests: [request("to_do")], reminders: [], documents: [] })).toBeNull();
    expect(pendingCheck("m2", { requests: [request("to_do")], reminders: [], documents })).toBeNull();
  });
  it("leaves out a whole request's due date: only its exams have results", () => {
    const due = { id: "r1", member_id: "m1", title: "Exams requested", exam_type: "mri", due_on: "2027-01-01", done: false };
    expect(pendingCheck("m1", { requests: [], reminders: [{ ...due, request_document_id: "q1" }], documents })).toBeNull();
    expect(pendingCheck("m1", { requests: [], reminders: [due], documents })).not.toBeNull();
  });
  it("changes with a new document, not with the order", () => {
    const more = [...documents, { id: "d2", member_id: "m1", document_type: "mri", document_date: "2026-12-03" }];
    const key = (d: typeof documents) => pendingCheck("m1", { requests: [request("to_do")], reminders: [], documents: d })!.key;
    expect(key(more)).not.toBe(key(documents));
    expect(key([...more].reverse())).toBe(key(more));
  });
});
