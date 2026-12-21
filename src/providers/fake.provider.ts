import { randomUUID } from 'node:crypto';
import type {
  ChatCompletionChunk,
  ChatRequest,
} from '../openai/chat-schema.js';
import { messageText } from '../openai/chat-schema.js';
import {
  type ChatProvider,
  type CompletionResult,
  type ProviderCall,
  ProviderError,
  type StreamPart,
  type Usage,
} from './provider.js';
import { fromFetchError } from './http.js';
import { estimateInputTokens, estimateTokens } from './tokens.js';

/**
 * What the fake provider does on its next call. Tests queue these to play
 * out every failure a real provider can produce, without a network.
 */
export type FakeStep =
  | { kind: 'reply'; text?: string; usage?: Partial<Usage>; delayMs?: number }
  | {
      kind: 'error';
      status: number;
      message?: string;
      retryAfterSeconds?: number;
    }
  /** Never answers: only the gateway's timeout or the client's hang-up ends it. */
  | { kind: 'hang' }
  /** Streams this many chunks, then the connection drops. */
  | { kind: 'cut'; afterChunks: number }
  | { kind: 'network' };

/**
 * How many words each fake model answers with. The smaller the model, the
 * shorter (and worse) the answer: enough to make the quality check in step 9
 * mean something, deterministically.
 */
const WORD_LIMIT: Record<string, number> = {
  'fake-small': 12,
  'fake-mid': 40,
};

/**
 * A provider that answers from memory. Every test uses it, and so does the
 * quick start, so the whole gateway runs without a single provider key.
 * By default it echoes the last user message back.
 */
export class FakeProvider implements ChatProvider {
  private readonly queue: FakeStep[] = [];
  /** Every request this provider received, as it received it. */
  readonly received: Array<{ upstreamModel: string; request: ChatRequest }> =
    [];
  /** How many calls ended because their signal aborted (hang-up or timeout). */
  aborted = 0;

  constructor(
    readonly name = 'fake',
    private readonly options: { chunkDelayMs?: number } = {},
  ) {}

  /** Queues behaviour for the next calls, in order. Then back to echoing. */
  enqueue(...steps: FakeStep[]): this {
    this.queue.push(...steps);
    return this;
  }

  reset(): void {
    this.queue.length = 0;
    this.received.length = 0;
    this.aborted = 0;
  }

  async complete(call: ProviderCall): Promise<CompletionResult> {
    const step = await this.begin(call);
    const text = this.answerText(step, call);
    const usage = this.usageFor(step, call.request, text);
    return {
      usage,
      completion: {
        id: `chatcmpl-fake-${randomUUID()}`,
        object: 'chat.completion',
        created: nowSeconds(),
        model: call.upstreamModel,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: text },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: usage.inputTokens + usage.cachedInputTokens,
          completion_tokens: usage.outputTokens,
          total_tokens:
            usage.inputTokens + usage.cachedInputTokens + usage.outputTokens,
        },
      },
    };
  }

  async stream(call: ProviderCall): Promise<AsyncIterable<StreamPart>> {
    const step = await this.begin(call);
    const text = this.answerText(step, call);
    const usage = this.usageFor(step, call.request, text);
    const id = `chatcmpl-fake-${randomUUID()}`;
    const created = nowSeconds();
    const pieces = splitIntoPieces(text);
    const cutAfter = step.kind === 'cut' ? step.afterChunks : undefined;
    const chunkDelayMs = this.options.chunkDelayMs ?? 0;
    const providerName = this.name;

    const chunk = (
      delta: ChatCompletionChunk['choices'][number]['delta'],
      finish: string | null,
    ): ChatCompletionChunk => ({
      id,
      object: 'chat.completion.chunk',
      created,
      model: call.upstreamModel,
      choices: [{ index: 0, delta, finish_reason: finish }],
    });

    return (async function* () {
      yield {
        kind: 'chunk',
        chunk: chunk({ role: 'assistant', content: '' }, null),
      } as const;
      for (const [i, piece] of pieces.entries()) {
        if (cutAfter !== undefined && i >= cutAfter) {
          throw new ProviderError(
            providerName,
            'stream_cut',
            'connection closed mid-stream',
          );
        }
        if (chunkDelayMs > 0) await sleep(chunkDelayMs, call.signal);
        if (call.signal.aborted)
          throw new ProviderError(providerName, 'aborted', 'aborted');
        yield {
          kind: 'chunk',
          chunk: chunk({ content: piece }, null),
        } as const;
      }
      yield { kind: 'chunk', chunk: chunk({}, 'stop') } as const;
      yield { kind: 'usage', usage } as const;
    })();
  }

  /** Records the call, then plays the next queued step up to "headers in". */
  private async begin(call: ProviderCall): Promise<FakeStep> {
    this.received.push({
      upstreamModel: call.upstreamModel,
      request: structuredClone(call.request),
    });
    const step = this.queue.shift() ?? { kind: 'reply' };
    switch (step.kind) {
      case 'error':
        throw new ProviderError(
          this.name,
          'http',
          step.message ?? `fake HTTP ${step.status}`,
          step.status,
          step.retryAfterSeconds === undefined
            ? undefined
            : step.retryAfterSeconds * 1000,
        );
      case 'network':
        throw new ProviderError(this.name, 'network', 'connection refused');
      case 'hang':
        await sleep(Number.MAX_SAFE_INTEGER, call.signal).catch(() => {
          this.aborted++;
        });
        // Like the real adapters: our own timeout is a timeout, the client
        // hanging up is an abort.
        throw fromFetchError(this.name, call.signal.reason, call.signal);
      case 'reply':
        if (step.delayMs) await sleep(step.delayMs, call.signal);
        return step;
      case 'cut':
        return step;
    }
  }

  private answerText(step: FakeStep, call: ProviderCall): string {
    if (step.kind === 'reply' && step.text !== undefined) return step.text;
    const lastUser = [...call.request.messages]
      .reverse()
      .find((m) => m.role === 'user');
    const answer = `Echo: ${lastUser ? messageText(lastUser) : ''}`;
    const limit = WORD_LIMIT[call.upstreamModel];
    return limit === undefined
      ? answer
      : answer.split(/\s+/).slice(0, limit).join(' ');
  }

  private usageFor(step: FakeStep, request: ChatRequest, text: string): Usage {
    const base: Usage = {
      inputTokens: estimateInputTokens(request),
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: estimateTokens(text),
    };
    return step.kind === 'reply' && step.usage
      ? { ...base, ...step.usage }
      : base;
  }
}

/** Two words per chunk, keeping the spaces, so joined chunks equal the text. */
function splitIntoPieces(text: string): string[] {
  const words = text.match(/\S+\s*/g) ?? [];
  const pieces: string[] = [];
  for (let i = 0; i < words.length; i += 2)
    pieces.push(words.slice(i, i + 2).join(''));
  return pieces;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, Math.min(ms, 2_147_483_647));
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
