import { type ChatRequest, messageText } from '../openai/chat-schema.js';

/**
 * A rough token count: about four characters per token for English text.
 * Good enough to estimate a cost before a call (budgets) and to fill in the
 * gaps when a stream breaks before the provider reports usage. Never used
 * when the provider reports real numbers.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateInputTokens(request: ChatRequest): number {
  // A few tokens of overhead per message for the role and separators.
  return request.messages.reduce(
    (sum, message) => sum + estimateTokens(messageText(message)) + 4,
    0,
  );
}
