import Anthropic from "@anthropic-ai/sdk";

/**
 * Runs a request in fast mode: the same model and answer, written up to 2.5
 * times faster, at twice the price per token. Fast mode has its own limits
 * and isn't open to every API account, so whenever it is refused, or the
 * connection drops, the request runs again at standard speed, with the SDK's
 * usual retries. A wrong API key would fail there too, and a request that was
 * stopped stays stopped.
 */
export async function fastOrStandard<T>(
  send: (params: { speed?: "fast" }, options: { maxRetries?: number }) => Promise<T>,
): Promise<T> {
  try {
    return await send({ speed: "fast" }, { maxRetries: 0 });
  } catch (error) {
    if (!(error instanceof Anthropic.AnthropicError) || error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.APIUserAbortError) throw error;
    const status = error instanceof Anthropic.APIError ? error.status : undefined;
    console.info(`Fast mode not used (${status ?? "no answer"}); reading at standard speed.`);
    return send({}, {});
  }
}
