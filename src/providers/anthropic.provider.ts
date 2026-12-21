import { randomUUID } from 'node:crypto';
import {
  type ChatCompletion,
  type ChatCompletionChunk,
  type ChatRequest,
  messageText,
  requestedMaxTokens,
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

/** The Messages API version this adapter speaks. */
export const ANTHROPIC_VERSION = '2026-10-21';
/** Anthropic requires max_tokens; used when the app sends none. */
const DEFAULT_MAX_TOKENS = 4096;

export interface AnthropicOptions {
  apiKey: string;
  baseUrl: string;
  fetch?: FetchFn;
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

interface AnthropicMessage {
  id: string;
  content: Array<{ type: string; text?: string }>;
  stop_reason: string | null;
  usage: AnthropicUsage;
}

/**
 * Translates OpenAI-format chat requests to Anthropic's Messages API and the
 * answers back, so apps keep one format whatever model serves them.
 *
 * Text only in v1: tool calls and images through this adapter are refused
 * with a 400 rather than half-translated.
 */
export class AnthropicProvider implements ChatProvider {
  readonly name = 'anthropic';
  private readonly fetchFn: FetchFn;

  constructor(private readonly options: AnthropicOptions) {
    this.fetchFn = options.fetch ?? fetch;
  }

  async complete({
    upstreamModel,
    request,
    signal,
  }: ProviderCall): Promise<CompletionResult> {
    const res = await this.post(
      toAnthropicRequest(upstreamModel, request, false),
      signal,
    );
    let message: AnthropicMessage;
    try {
      message = (await res.json()) as AnthropicMessage;
    } catch (error) {
      throw fromFetchError(this.name, error, signal);
    }
    const usage = normalizeAnthropicUsage(message.usage);
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('');
    const completion: ChatCompletion = {
      id: message.id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: upstreamModel,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: text },
          finish_reason: finishReason(message.stop_reason),
        },
      ],
      usage: {
        prompt_tokens:
          usage.inputTokens + usage.cachedInputTokens + usage.cacheWriteTokens,
        completion_tokens: usage.outputTokens,
        total_tokens:
          usage.inputTokens +
          usage.cachedInputTokens +
          usage.cacheWriteTokens +
          usage.outputTokens,
        prompt_tokens_details: { cached_tokens: usage.cachedInputTokens },
      },
    };
    return { completion, usage };
  }

  async stream({
    upstreamModel,
    request,
    signal,
  }: ProviderCall): Promise<AsyncIterable<StreamPart>> {
    const res = await this.post(
      toAnthropicRequest(upstreamModel, request, true),
      signal,
    );
    if (!res.body)
      throw new ProviderError(this.name, 'stream_cut', 'empty stream body');
    const name = this.name;
    const events = parseSse(res.body);
    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (
      delta: ChatCompletionChunk['choices'][number]['delta'],
      finish: string | null,
    ): ChatCompletionChunk => ({
      id,
      object: 'chat.completion.chunk',
      created,
      model: upstreamModel,
      choices: [{ index: 0, delta, finish_reason: finish }],
    });

    return (async function* () {
      // Input counts arrive in message_start, output counts in message_delta.
      let usage: AnthropicUsage = {};
      let stopped = false;
      try {
        for await (const { data } of events) {
          const event = JSON.parse(data) as {
            type: string;
            message?: { usage?: AnthropicUsage };
            delta?: {
              type?: string;
              text?: string;
              stop_reason?: string | null;
            };
            usage?: AnthropicUsage;
          };
          switch (event.type) {
            case 'message_start':
              usage = { ...usage, ...event.message?.usage };
              yield {
                kind: 'chunk',
                chunk: chunk({ role: 'assistant', content: '' }, null),
              } as const;
              break;
            case 'content_block_delta':
              // Thinking and signature deltas are not part of the answer.
              if (event.delta?.type === 'text_delta' && event.delta.text) {
                yield {
                  kind: 'chunk',
                  chunk: chunk({ content: event.delta.text }, null),
                } as const;
              }
              break;
            case 'message_delta':
              usage = { ...usage, ...event.usage };
              yield {
                kind: 'chunk',
                chunk: chunk(
                  {},
                  finishReason(event.delta?.stop_reason ?? null),
                ),
              } as const;
              break;
            case 'message_stop':
              stopped = true;
              yield {
                kind: 'usage',
                usage: normalizeAnthropicUsage(usage),
              } as const;
              break;
            case 'error':
              // Overloaded mid-stream, for example.
              throw new ProviderError(
                name,
                'stream_cut',
                'error event in stream',
              );
            default:
              break; // ping, content_block_start, content_block_stop
          }
        }
      } catch (error) {
        throw fromFetchError(name, error, signal);
      }
      if (!stopped)
        throw new ProviderError(
          name,
          'stream_cut',
          'stream ended without message_stop',
        );
    })();
  }

  private post(body: unknown, signal: AbortSignal): Promise<Response> {
    return postJson(
      this.name,
      this.fetchFn,
      `${this.options.baseUrl.replace(/\/+$/, '')}/messages`,
      {
        'x-api-key': this.options.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body,
      signal,
    );
  }
}

/**
 * OpenAI request to Anthropic request. System and developer messages become
 * the top-level `system`. Sampling parameters (temperature, top_p) are
 * dropped: API version 2026-10-21 rejects them on every model.
 */
export function toAnthropicRequest(
  model: string,
  request: ChatRequest,
  stream: boolean,
) {
  if (
    request.tools !== undefined ||
    request.messages.some((m) => m.role === 'tool')
  ) {
    throw new ProviderError(
      'anthropic',
      'http',
      'Tool calls through the Anthropic adapter are not supported yet',
      400,
    );
  }
  const system: string[] = [];
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const message of request.messages) {
    if (
      Array.isArray(message.content) &&
      message.content.some((part) => part.type !== 'text')
    ) {
      throw new ProviderError(
        'anthropic',
        'http',
        'Only text content is supported through the Anthropic adapter',
        400,
      );
    }
    const text = messageText(message);
    if (message.role === 'system' || message.role === 'developer')
      system.push(text);
    else
      messages.push({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: text,
      });
  }
  const stop = request.stop;
  return {
    model,
    max_tokens: requestedMaxTokens(request) ?? DEFAULT_MAX_TOKENS,
    messages,
    ...(system.length ? { system: system.join('\n\n') } : {}),
    ...(stop ? { stop_sequences: Array.isArray(stop) ? stop : [stop] } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

export function normalizeAnthropicUsage(usage: AnthropicUsage): Usage {
  return {
    inputTokens: usage.input_tokens ?? 0,
    cachedInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
  };
}

function finishReason(stopReason: string | null): string | null {
  switch (stopReason) {
    case null:
      return null;
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool_calls';
    case 'refusal':
      return 'content_filter';
    default:
      return 'stop';
  }
}
