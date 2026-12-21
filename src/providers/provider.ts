import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatRequest,
} from '../openai/chat-schema.js';

/**
 * Token counts in one shape for every provider. Providers report them
 * differently (OpenAI counts cached tokens inside prompt_tokens, Anthropic
 * reports them beside input_tokens), so each adapter converts once and the
 * rest of the gateway never cares.
 */
export interface Usage {
  /** Input tokens billed at the normal input price (cache misses). */
  inputTokens: number;
  /** Input tokens read from the provider's prompt cache (cheaper). */
  cachedInputTokens: number;
  /** Input tokens written to the prompt cache (Anthropic: dearer than input). */
  cacheWriteTokens: number;
  outputTokens: number;
}

export const ZERO_USAGE: Usage = Object.freeze({
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
});

export interface ProviderCall {
  /** The model name the provider knows (an Azure deployment name, say). */
  upstreamModel: string;
  /** The client's request, after the gateway's changes (masking, limits). */
  request: ChatRequest;
  /** Aborts when the client hangs up or the attempt times out. */
  signal: AbortSignal;
}

export interface CompletionResult {
  completion: ChatCompletion;
  usage: Usage;
}

/** What a streaming call yields: OpenAI-shaped chunks, then the usage once. */
export type StreamPart =
  | { kind: 'chunk'; chunk: ChatCompletionChunk }
  | { kind: 'usage'; usage: Usage };

export interface ChatProvider {
  readonly name: string;
  complete(call: ProviderCall): Promise<CompletionResult>;
  /**
   * Opens the stream. The promise settles once the provider has answered
   * (headers in), so an error before the first byte can still be retried or
   * sent elsewhere; errors after that surface while iterating.
   */
  stream(call: ProviderCall): Promise<AsyncIterable<StreamPart>>;
}

export type ProviderErrorKind =
  'http' | 'timeout' | 'network' | 'stream_cut' | 'aborted';

/** A failed call to a provider, classified so the gateway can decide what to do. */
export class ProviderError extends Error {
  override name = 'ProviderError';

  constructor(
    readonly provider: string,
    readonly kind: ProviderErrorKind,
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}
