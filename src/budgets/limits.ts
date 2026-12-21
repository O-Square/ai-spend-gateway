import type { ChatRequest } from '../openai/chat-schema.js';
import { GatewayError } from '../openai/errors.js';
import { estimateInputTokens } from '../providers/tokens.js';

export interface RequestLimits {
  maxOutputTokens: number;
  maxInputTokens: number;
}

/**
 * The per-request token limits: one runaway call (a loop that keeps
 * appending to its own prompt, a "write me everything" request) has a
 * bounded cost. These are limits in code; a prompt asking the model to be
 * brief is not a limit.
 *
 * Output: every request leaves with an output limit no higher than the
 * tenant's. The app's own limit is kept when it is lower.
 * Input: refused when the estimate is over the limit.
 */
export function applyLimits(
  request: ChatRequest,
  limits: RequestLimits,
): { request: ChatRequest; maxOutputTokens: number; inputTokens: number } {
  const inputTokens = estimateInputTokens(request);
  if (inputTokens > limits.maxInputTokens) {
    throw new GatewayError(
      400,
      'invalid_request_error',
      `Request too large: about ${inputTokens} input tokens, the limit is ${limits.maxInputTokens}`,
      'input_too_large',
    );
  }

  // Keep the field the app used. OpenAI's newer models only accept
  // max_completion_tokens; adapters for providers that only know
  // max_tokens translate it.
  const usesLegacyField =
    request.max_tokens != null && request.max_completion_tokens == null;
  const asked = usesLegacyField
    ? request.max_tokens!
    : (request.max_completion_tokens ?? Infinity);
  const maxOutputTokens = Math.min(asked, limits.maxOutputTokens);
  const limited: ChatRequest = usesLegacyField
    ? { ...request, max_tokens: maxOutputTokens }
    : { ...request, max_completion_tokens: maxOutputTokens };
  return { request: limited, maxOutputTokens, inputTokens };
}
