import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { matchExamsToResults } from "./match-exams";

const exam = (id: string, name: string) => ({ id, name, exam_type: "ultrasound", body_site: null, requested_on: "2026-12-01", doctor: null });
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
      { exam: "E1", document: "D1", certain: true }, { exam: "E2", document: "D1", certain: false }, { exam: "E3", document: "D1", certain: true },
    ] })));
    expect(await matchExamsToResults(input)).toEqual([
      { examId: "pelvic", documentId: "doc", certain: true }, { examId: "prostate", documentId: "doc", certain: false },
    ]);
  });
  it("never takes an answer that was cut off or refused for 'no matches'", async () => {
    fetchMock.mockImplementation(reply("", "max_tokens"));
    await expect(matchExamsToResults(input)).rejects.toThrow();
    fetchMock.mockImplementation(reply("", "refusal"));
    await expect(matchExamsToResults(input)).rejects.toThrow();
  });
});
