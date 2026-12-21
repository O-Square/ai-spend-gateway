import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '../openai/chat-schema.js';
import {
  ANTHROPIC_VERSION,
  AnthropicProvider,
  toAnthropicRequest,
} from './anthropic.provider.js';
import {
  collect,
  jsonResponse,
  scriptedFetch,
  sseResponse,
} from './testing.js';

const signal = new AbortController().signal;
const provider = (f: ReturnType<typeof scriptedFetch>) =>
  new AnthropicProvider({
    apiKey: 'sk-ant-test',
    baseUrl: 'https://api.anthropic.test/v1',
    fetch: f.fetch,
  });

describe('toAnthropicRequest', () => {
  it('moves system messages to the top and drops sampling parameters', () => {
    const request: ChatRequest = {
      model: 'auto',
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 300,
      stop: 'END',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'Bye' },
      ],
    };
    expect(toAnthropicRequest('claude-haiku-5-5', request, false)).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 300,
      system: 'Be brief.',
      stop_sequences: ['END'],
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'Bye' },
      ],
    });
  });

  it('refuses tools rather than half-translating them', () => {
    expect(() =>
      toAnthropicRequest(
        'm',
        { model: 'm', messages: [{ role: 'user', content: 'x' }], tools: [] },
        false,
      ),
    ).toThrow(/not supported/);
  });

  it('refuses images', () => {
    expect(() =>
      toAnthropicRequest(
        'm',
        {
          model: 'm',
          messages: [{ role: 'user', content: [{ type: 'image_url' }] }],
        },
        false,
      ),
    ).toThrow(/Only text/);
  });
});

describe('AnthropicProvider', () => {
  const request: ChatRequest = {
    model: 'auto',
    messages: [{ role: 'user', content: 'Hi' }],
  };

  it('answers in OpenAI format with cache reads and writes kept apart', async () => {
    const f = scriptedFetch(
      jsonResponse({
        id: 'msg_1',
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: 'Hello!' },
        ],
        stop_reason: 'max_tokens',
        usage: {
          input_tokens: 10,
          output_tokens: 3,
          cache_read_input_tokens: 200,
          cache_creation_input_tokens: 50,
        },
      }),
    );
    const { completion, usage } = await provider(f).complete({
      upstreamModel: 'claude-haiku-5-5',
      request,
      signal,
    });
    expect(f.calls[0]?.headers).toMatchObject({
      'x-api-key': 'sk-ant-test',
      'anthropic-version': ANTHROPIC_VERSION,
    });
    expect(f.calls[0]?.url).toBe('https://api.anthropic.test/v1/messages');
    expect(completion.choices[0]).toMatchObject({
      message: { content: 'Hello!' },
      finish_reason: 'length',
    });
    expect(completion.usage?.prompt_tokens).toBe(260);
    expect(usage).toEqual({
      inputTokens: 10,
      cachedInputTokens: 200,
      cacheWriteTokens: 50,
      outputTokens: 3,
    });
  });

  it('turns the event stream into OpenAI chunks, then usage', async () => {
    const ev = (type: string, body: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;
    const f = scriptedFetch(
      sseResponse([
        ev('message_start', {
          message: { usage: { input_tokens: 12, cache_read_input_tokens: 0 } },
        }),
        ev('content_block_start', { index: 0 }),
        ev('ping', {}),
        ev('content_block_delta', {
          delta: { type: 'thinking_delta', thinking: '' },
        }),
        ev('content_block_delta', {
          delta: { type: 'text_delta', text: 'Hel' },
        }),
        ev('content_block_delta', {
          delta: { type: 'text_delta', text: 'lo' },
        }),
        ev('message_delta', {
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 4 },
        }),
        ev('message_stop', {}),
      ]),
    );
    const parts = await collect(
      await provider(f).stream({
        upstreamModel: 'claude-haiku-5-5',
        request,
        signal,
      }),
    );
    const text = parts
      .flatMap((p) =>
        p.kind === 'chunk' ? [p.chunk.choices[0]?.delta.content ?? ''] : [],
      )
      .join('');
    expect(text).toBe('Hello');
    expect(parts.at(-2)).toMatchObject({
      kind: 'chunk',
      chunk: { choices: [{ finish_reason: 'stop' }] },
    });
    expect(parts.at(-1)).toEqual({
      kind: 'usage',
      usage: {
        inputTokens: 12,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 4,
      },
    });
  });

  it('treats an error event mid-stream as a cut stream', async () => {
    const f = scriptedFetch(
      sseResponse([
        `data: ${JSON.stringify({ type: 'message_start', message: { usage: {} } })}\n\n`,
        `data: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error' } })}\n\n`,
      ]),
    );
    const parts = await provider(f).stream({
      upstreamModel: 'm',
      request,
      signal,
    });
    await expect(collect(parts)).rejects.toMatchObject({ kind: 'stream_cut' });
  });
});
