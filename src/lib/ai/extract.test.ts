import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { extractDocument, ExtractionError } from "./extract";

const result = (n: number) => ({
  analyte_name: `Test ${n}`, specimen: "blood", biomarker_code: null, value: "5,6", unit: "mg/dL", reference_range: null,
  reference_low: null, reference_high: null, lab_flag: null, result_date: null, confident: true,
});
const reading = {
  is_health_document: true, patient_name: "Ana Teste", patient_date_of_birth: null, document_type: "blood_test", title: "Blood Test",
  document_date: "2026-12-28", provider: null, summary: "A blood test.", doctor_name: null, specialty: null,
  results: [result(1), result(2)], requested_exams: [],
};
const answer = JSON.stringify(reading);

type Block = { type: "text"; text: string } | { type: "fallback"; from: { model: string }; to: { model: string } };

/** Claude's answer as it arrives: streamed, or whole when streaming wasn't asked for. */
function reply(blocks: Block[], stopReason: string, options: { drop?: boolean } = {}) {
  return async (_url: unknown, init?: RequestInit) => {
    const usage = { input_tokens: 10, output_tokens: 10 };
    const message = { id: "msg_1", type: "message", role: "assistant", model: "m", stop_sequence: null, usage };
    if (!JSON.parse(String(init?.body)).stream) return Response.json({ ...message, content: blocks, stop_reason: stopReason });
    const events: object[] = [{ type: "message_start", message: { ...message, content: [], stop_reason: null } }];
    blocks.forEach((block, index) => {
      events.push({ type: "content_block_start", index, content_block: block.type === "text" ? { type: "text", text: "" } : block });
      if (block.type === "text") events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } });
      events.push({ type: "content_block_stop", index });
    });
    if (!options.drop) events.push({ type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage }, { type: "message_stop" });
    const chunks = events.map((e) => new TextEncoder().encode(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`));
    const body = new ReadableStream({
      pull(controller) {
        const next = chunks.shift();
        if (next) controller.enqueue(next);
        else if (options.drop) controller.error(new TypeError("terminated"));
        else controller.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
}

const read = () => extractDocument({ bytes: new Uint8Array([1]), mimeType: "application/pdf", filename: "report.pdf", biomarkers: [] });

describe("extractDocument", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reads a document", async () => {
    fetchMock.mockImplementation(reply([{ type: "text", text: answer }], "end_turn"));
    expect((await read()).results).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is told that an underlined exam is the selected one", async () => {
    fetchMock.mockImplementation(reply([{ type: "text", text: answer }], "end_turn"));
    await read();
    expect(JSON.stringify(JSON.parse(String(fetchMock.mock.calls[0][1].body)).system)).toContain("an underlined exam is the selected one");
  });

  it("says so when the document is too long, though the answer is cut off mid-way", async () => {
    fetchMock.mockImplementation(reply([{ type: "text", text: answer.slice(0, 300) }], "max_tokens"));
    await expect(read()).rejects.toThrow(new ExtractionError("This document is too long to process in one go."));
  });

  it("reports a refusal that comes mid-answer", async () => {
    fetchMock.mockImplementation(reply([{ type: "text", text: answer.slice(0, 300) }], "refusal"));
    await expect(read()).rejects.toThrow(new ExtractionError("This document could not be processed automatically."));
  });

  it("uses the fallback model's answer, not what the first model left unfinished", async () => {
    const switched = { type: "fallback", from: { model: "a" }, to: { model: "b" } } as const;
    fetchMock.mockImplementation(reply([{ type: "text", text: answer.slice(0, 300) }, switched, { type: "text", text: answer }], "end_turn"));
    expect((await read()).patient_name).toBe("Ana Teste");
    fetchMock.mockImplementation(reply([{ type: "text", text: answer.slice(0, 300) }, switched, { type: "text", text: answer.slice(300) }], "end_turn"));
    expect((await read()).patient_name).toBe("Ana Teste");
  });

  it("explains an answer it can't use without repeating what the document says", async () => {
    for (const text of ["Ana Teste has", JSON.stringify({ ...reading, results: null })]) {
      fetchMock.mockImplementation(reply([{ type: "text", text }], "end_turn"));
      const error = await read().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExtractionError);
      expect((error as Error).message).not.toContain("Ana");
    }
  });

  it("reads again at standard speed when the connection drops mid-answer", async () => {
    fetchMock.mockImplementationOnce(reply([{ type: "text", text: answer.slice(0, 300) }], "end_turn", { drop: true }))
      .mockImplementation(reply([{ type: "text", text: answer }], "end_turn"));
    expect((await read()).results).toHaveLength(2);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)).speed)).toEqual(["fast", undefined]);
  });

  it("says so when reading takes too long, and doesn't start again", async () => {
    const stop = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(stop.signal);
    fetchMock.mockImplementation((_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      stop.abort();
    }));
    await expect(read()).rejects.toThrow("took too long");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
