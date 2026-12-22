import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fastOrStandard } from "./fast-mode";

const apiError = (status: number) => Anthropic.APIError.generate(status, { error: { message: "x" } }, "x", new Headers());

describe("fastOrStandard", () => {
  beforeEach(() => void vi.spyOn(console, "info").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it("asks once at fast speed", async () => {
    const send = vi.fn().mockResolvedValue("read");
    expect(await fastOrStandard(send)).toBe("read");
    expect(send.mock.calls).toEqual([[{ speed: "fast" }, { maxRetries: 0 }]]);
  });

  it("reads at standard speed when fast mode is busy or not available", async () => {
    for (const status of [429, 529, 400, 403]) {
      const send = vi.fn().mockRejectedValueOnce(apiError(status)).mockResolvedValue("read");
      expect(await fastOrStandard(send)).toBe("read");
      expect(send.mock.calls[1]).toEqual([{}, {}]);
    }
  });

  it("reports the standard request's error, and doesn't repeat a wrong API key", async () => {
    const busy = apiError(429);
    await expect(fastOrStandard(vi.fn().mockRejectedValueOnce(apiError(529)).mockRejectedValue(busy))).rejects.toBe(busy);
    const wrongKey = vi.fn().mockRejectedValue(apiError(401));
    await expect(fastOrStandard(wrongKey)).rejects.toBeInstanceOf(Anthropic.AuthenticationError);
    expect(wrongKey).toHaveBeenCalledTimes(1);
  });
});
