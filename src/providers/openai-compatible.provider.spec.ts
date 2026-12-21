import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '../openai/chat-schema.js';
import { OpenAICompatibleProvider } from './openai-compatible.provider.js';
import { ProviderError } from './provider.js';
import {
  collect,
  jsonResponse,
  scriptedFetch,
  sseResponse,
} from './testing.js';

const request: ChatRequest = {
  model: 'cheap',
  messages: [{ role: 'user', content: 'hi' }],
  seed: 1,
};
const signal = new AbortController().signal;

function provider(
  f: ReturnType<typeof scriptedFetch>,
  requestStreamUsage = true,
) {
  return new OpenAICompatibleProvider({
    name: 'openai',
    baseUrl: 'https://api.example.test/v1/',
    headers: { authorization: 'Bearer sk-test' },
    requestStreamUsage,
    fetch: f.fetch,
  });
}

describe('OpenAICompatibleProvider', () => {
  it('forwards the request with the upstream model and splits cached tokens out', async () => {
    const f = scriptedFetch(
      jsonResponse({
        id: 'x',
        object: 'chat.completion',
        created: 1,
        model: 'gpt-6-luna',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'hello' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 5,
          total_tokens: 105,
          prompt_tokens_details: { cached_tokens: 60 },
        },
      }),
    );
    const { usage } = await provider(f).complete({
      upstreamModel: 'gpt-6-luna',
      request,
      signal,
    });
    expect(f.calls[0]).toMatchObject({
      url: 'https://api.example.test/v1/chat/completions',
      headers: { authorization: 'Bearer sk-test' },
      body: { model: 'gpt-6-luna', seed: 1, stream: false },
    });
    expect(usage).toEqual({
      inputTokens: 40,
      cachedInputTokens: 60,
      cacheWriteTokens: 0,
      outputTokens: 5,
    });
  });

  it('asks for stream usage and reports it after the chunks', async () => {
    const chunk = (content: string) =>
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
    const usage = `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 } })}\n\n`;
    const f = scriptedFetch(
      sseResponse([chunk('Hel'), chunk('lo'), usage, 'data: [DONE]\n\n']),
    );
    const parts = await collect(
      await provider(f).stream({ upstreamModel: 'm', request, signal }),
    );
    expect(f.calls[0]?.body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(parts.map((p) => p.kind)).toEqual(['chunk', 'chunk', 'usage']);
    expect(parts[2]).toEqual({
      kind: 'usage',
      usage: {
        inputTokens: 9,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 2,
      },
    });
  });

  it('leaves stream_options alone for providers that send usage anyway', async () => {
    const f = scriptedFetch(sseResponse(['data: [DONE]\n\n']));
    await collect(
      await provider(f, false).stream({ upstreamModel: 'm', request, signal }),
    );
    expect(f.calls[0]?.body).not.toHaveProperty('stream_options');
  });

  it('calls a stream without [DONE] a cut stream', async () => {
    const f = scriptedFetch(
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'a' } }] })}\n\n`,
      ]),
    );
    const parts = await provider(f).stream({
      upstreamModel: 'm',
      request,
      signal,
    });
    await expect(collect(parts)).rejects.toMatchObject({ kind: 'stream_cut' });
  });

  it('classifies an HTTP error with its status and Retry-After', async () => {
    const f = scriptedFetch(
      jsonResponse({ error: { message: 'slow down' } }, 429, {
        'retry-after': '3',
      }),
    );
    const error = await provider(f)
      .complete({ upstreamModel: 'm', request, signal })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({
      kind: 'http',
      status: 429,
      retryAfterMs: 3000,
    });
    expect((error as Error).message).toContain('slow down');
  });

  it('classifies a refused connection as a network error', async () => {
    const f = scriptedFetch(new TypeError('fetch failed'));
    await expect(
      provider(f).complete({ upstreamModel: 'm', request, signal }),
    ).rejects.toMatchObject({ kind: 'network' });
  });

  it('classifies our own timeout as a timeout', async () => {
    const f = scriptedFetch(new DOMException('timed out', 'TimeoutError'));
    const timeout = AbortSignal.abort(
      new DOMException('timed out', 'TimeoutError'),
    );
    await expect(
      provider(f).complete({ upstreamModel: 'm', request, signal: timeout }),
    ).rejects.toMatchObject({ kind: 'timeout' });
  });
});

describe('OpenAICompatibleProvider for providers that only know max_tokens', () => {
  it('renames max_completion_tokens to max_tokens', async () => {
    const f = scriptedFetch(
      jsonResponse({
        id: 'x',
        object: 'chat.completion',
        created: 1,
        model: 'm',
        choices: [],
      }),
    );
    const mistral = new OpenAICompatibleProvider({
      name: 'mistral',
      baseUrl: 'https://api.example.test/v1',
      headers: {},
      requestStreamUsage: false,
      legacyMaxTokens: true,
      fetch: f.fetch,
    });
    await mistral.complete({
      upstreamModel: 'mistral-small-latest',
      request: { ...request, max_completion_tokens: 300 },
      signal,
    });
    expect(f.calls[0]?.body).toMatchObject({ max_tokens: 300 });
    expect(f.calls[0]?.body).not.toHaveProperty('max_completion_tokens');
  });
});
