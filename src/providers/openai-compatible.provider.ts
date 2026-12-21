import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatRequest,
  OpenAIUsage,
} from '../openai/chat-schema.js';
import { fromFetchError, type FetchFn, postJson } from './http.js';
import {
  type ChatProvider,
  type CompletionResult,
  type ProviderCall,
  ProviderError,
  type StreamPart,
  type Usage,
} from './provider.js';
import { parseSse } from './sse-parser.js';

export interface OpenAICompatibleOptions {
  name: string;
  /** Up to and including /v1, without a trailing slash. */
  baseUrl: string;
  /** Auth headers: `Authorization: Bearer` for OpenAI and Mistral, `api-key` for Azure. */
  headers: Record<string, string>;
  /**
   * Ask for usage in streams with `stream_options.include_usage`. OpenAI and
   * Azure only send token counts in a stream when asked.
   */
  requestStreamUsage: boolean;
  /**
   * Mistral only knows `max_tokens`. The gateway sets
   * `max_completion_tokens` (OpenAI's current name), so this adapter renames it.
   */
  legacyMaxTokens?: boolean;
  fetch?: FetchFn;
}

/**
 * OpenAI, Azure OpenAI and Mistral speak the same chat completions format,
 * so one adapter serves all three. The request goes out as the app sent it,
 * with the model swapped for the provider's name.
 */
export class OpenAICompatibleProvider implements ChatProvider {
  readonly name: string;
  private readonly fetchFn: FetchFn;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.name = options.name;
    this.fetchFn = options.fetch ?? fetch;
  }

  async complete({
    upstreamModel,
    request,
    signal,
  }: ProviderCall): Promise<CompletionResult> {
    const res = await postJson(
      this.name,
      this.fetchFn,
      this.url(),
      this.options.headers,
      { ...this.prepare(request), model: upstreamModel, stream: false },
      signal,
    );
    let completion: ChatCompletion;
    try {
      completion = (await res.json()) as ChatCompletion;
    } catch (error) {
      throw fromFetchError(this.name, error, signal);
    }
    return { completion, usage: normalizeUsage(completion.usage) };
  }

  async stream({
    upstreamModel,
    request,
    signal,
  }: ProviderCall): Promise<AsyncIterable<StreamPart>> {
    const body = {
      ...this.prepare(request),
      model: upstreamModel,
      stream: true,
      ...(this.options.requestStreamUsage
        ? { stream_options: { ...request.stream_options, include_usage: true } }
        : {}),
    };
    const res = await postJson(
      this.name,
      this.fetchFn,
      this.url(),
      this.options.headers,
      body,
      signal,
    );
    if (!res.body)
      throw new ProviderError(this.name, 'stream_cut', 'empty stream body');
    const name = this.name;
    const events = parseSse(res.body);

    return (async function* () {
      let sawDone = false;
      try {
        for await (const { data } of events) {
          if (data === '[DONE]') {
            sawDone = true;
            break;
          }
          const chunk = JSON.parse(data) as ChatCompletionChunk & {
            error?: unknown;
          };
          if (chunk.error)
            throw new ProviderError(
              name,
              'stream_cut',
              'error event in stream',
            );
          if (chunk.choices?.length) {
            const { usage: _usage, ...rest } = chunk;
            yield {
              kind: 'chunk',
              chunk: rest as ChatCompletionChunk,
            } as const;
          }
          if (chunk.usage)
            yield {
              kind: 'usage',
              usage: normalizeUsage(chunk.usage),
            } as const;
        }
      } catch (error) {
        throw fromFetchError(name, error, signal);
      }
      // A stream that stops without [DONE] was cut, however clean it looked.
      if (!sawDone)
        throw new ProviderError(
          name,
          'stream_cut',
          'stream ended without [DONE]',
        );
    })();
  }

  private prepare(request: ChatRequest): ChatRequest {
    if (
      !this.options.legacyMaxTokens ||
      request.max_completion_tokens == null
    ) {
      return request;
    }
    const { max_completion_tokens, ...rest } = request;
    return { ...rest, max_tokens: max_completion_tokens };
  }

  private url(): string {
    return `${this.options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  }
}

/** OpenAI counts cached tokens inside prompt_tokens; we keep them apart. */
export function normalizeUsage(usage: OpenAIUsage | null | undefined): Usage {
  const prompt = usage?.prompt_tokens ?? 0;
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    inputTokens: Math.max(0, prompt - cached),
    cachedInputTokens: cached,
    cacheWriteTokens: 0,
    outputTokens: usage?.completion_tokens ?? 0,
  };
}
