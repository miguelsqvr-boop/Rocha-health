import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { matchExamsToResults } from "./match-exams";

const exam = (id: string, name: string) => ({ id, name, exam_types: ["ultrasound"], body_site: null, requested_on: "2026-12-01", doctor: null });
const document = { id: "doc", document_type: "ultrasound", title: "Ecografia pélvica e prostática", document_date: "2026-11-20", provider: null, summary: null, tests: [] };
const input = {
  exams: [exam("pelvic", "Ecografia pélvica"), exam("prostate", "Ecografia prostática")],
  documents: [document],
  allowed: [{ examId: "pelvic", documentId: "doc" }, { examId: "prostate", documentId: "doc" }],
};

function reply(text: string, stop_reason = "end_turn") {
  return async () => Response.json({
    id: "msg_1", type: "message", role: "assistant", model: "m", stop_sequence: null, stop_reason,
    content: text ? [{ type: "text", text }] : [], usage: { input_tokens: 1, output_tokens: 1 },
  });
}

describe("matchExamsToResults", () => {
  const fetchMock = vi.fn();
  beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", "test"); vi.stubGlobal("fetch", fetchMock); });
  afterEach(() => { fetchMock.mockReset(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("lets one report answer several exams, and says which are certain", async () => {
    fetchMock.mockImplementation(reply(JSON.stringify({ matches: [
      { exam: "E1", document: "D1", certain: true, missing: ["x"] }, { exam: "E2", document: "D1", certain: false, missing: [] }, { exam: "E3", document: "D1", certain: true, missing: [] },
    ] })));
    expect(await matchExamsToResults(input)).toEqual([
      { examId: "pelvic", documentId: "doc", certain: true, missing: [] }, { examId: "prostate", documentId: "doc", certain: false, missing: [] },
    ]);
  });
  it("asks about a prescription of lab tests as a whole, and says what the report lacks", async () => {
    fetchMock.mockImplementation(reply(JSON.stringify({ matches: [{ exam: "E1", document: "D1", certain: true, missing: ["TSH"] }] })));
    const lab = { ...exam("lab", "Lab tests (2)"), exam_types: ["blood_test"], tests: ["Hemograma", "TSH"] };
    expect(await matchExamsToResults({ exams: [lab], documents: [document], allowed: [{ examId: "lab", documentId: "doc" }] }))
      .toEqual([{ examId: "lab", documentId: "doc", certain: true, missing: ["TSH"] }]);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].content;
    expect(sent).toContain("E1: one prescription of 2 lab tests: Hemograma; TSH — Blood test; requested 1 Dec 2026");
  });
  it("never takes an answer that was cut off or refused for 'no matches'", async () => {
    fetchMock.mockImplementation(reply("", "max_tokens"));
    await expect(matchExamsToResults(input)).rejects.toThrow();
    fetchMock.mockImplementation(reply("", "refusal"));
    await expect(matchExamsToResults(input)).rejects.toThrow();
  });
});
