import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ACME_KEY,
  SUPPORT_TAGS,
  sseEvents,
  startTestApp,
  streamedText,
  type TestApp,
} from './support/app.js';

describe('POST /v1/chat/completions', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => {
    t.fake.reset();
    t.backup.reset();
  });

  const chat = (body: object, key = ACME_KEY) =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${key}`)
      .set(SUPPORT_TAGS)
      .send(body);

  const hello = {
    model: 'fake-large',
    messages: [{ role: 'user', content: 'Hello there' }],
  };

  describe('auth', () => {
    it('refuses a request without a key, in OpenAI error format', async () => {
      const res = await t.http.post('/v1/chat/completions').send(hello);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: expect.objectContaining({
          type: 'authentication_error',
          code: 'missing_api_key',
        }),
      });
    });

    it('refuses an unknown key', async () => {
      const res = await chat(hello, 'sk-gw-nope');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('invalid_api_key');
    });

    it('leaves the health check open', async () => {
      await t.http.get('/health').expect(200, { status: 'ok' });
    });
  });

  describe('without streaming', () => {
    it('answers in OpenAI format', async () => {
      const res = await chat(hello).expect(200);
      expect(res.body).toMatchObject({
        object: 'chat.completion',
        model: 'fake-large',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Echo: Hello there' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: expect.any(Number),
          completion_tokens: expect.any(Number),
        },
      });
    });

    it('forwards fields it does not know, untouched', async () => {
      await chat({
        ...hello,
        seed: 7,
        response_format: { type: 'json_object' },
      }).expect(200);
      expect(t.fake.received[0]?.request).toMatchObject({
        seed: 7,
        response_format: { type: 'json_object' },
      });
    });

    it('sends the upstream model name, not the catalog name', async () => {
      await chat({ ...hello, model: 'backup-large' }).expect(200);
      expect(t.backup.received[0]?.upstreamModel).toBe('fake-large');
    });

    it('rejects a model that is not in the catalog', async () => {
      const res = await chat({ ...hello, model: 'gpt-everything' });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('model_not_found');
      expect(t.fake.received).toHaveLength(0);
    });

    it('rejects a body without messages', async () => {
      const res = await chat({ model: 'fake-large' });
      expect(res.status).toBe(400);
      expect(res.body.error.type).toBe('invalid_request_error');
    });

    it('passes a provider 400 on to the client', async () => {
      t.fake.enqueue({
        kind: 'error',
        status: 400,
        message: 'context too long',
      });
      const res = await chat(hello);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('upstream_rejected');
    });

    it('answers 502 when the provider fails', async () => {
      t.fake.enqueue({ kind: 'error', status: 500 });
      const res = await chat(hello);
      expect(res.status).toBe(502);
      expect(res.body.error.type).toBe('upstream_error');
    });

    it('answers 504 when the provider never answers', async () => {
      t.fake.enqueue({ kind: 'hang' });
      const res = await chat(hello);
      expect(res.status).toBe(504);
    });
  });

  describe('with streaming', () => {
    it('streams OpenAI chunks and ends with [DONE]', async () => {
      const res = await chat({ ...hello, stream: true }).expect(200);
      expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
      const events = sseEvents(res.text);
      expect(events.at(-1)).toBe('[DONE]');
      expect(streamedText(events)).toBe('Echo: Hello there');
      expect(events[0]).toMatchObject({
        object: 'chat.completion.chunk',
        model: 'fake-large',
      });
    });

    it('adds the usage chunk only when the client asks for it', async () => {
      const without = sseEvents((await chat({ ...hello, stream: true })).text);
      expect(
        without.some(
          (e) => typeof e === 'object' && e !== null && 'usage' in e,
        ),
      ).toBe(false);

      const withUsage = sseEvents(
        (
          await chat({
            ...hello,
            stream: true,
            stream_options: { include_usage: true },
          })
        ).text,
      );
      expect(withUsage.at(-2)).toMatchObject({
        choices: [],
        usage: { completion_tokens: expect.any(Number) },
      });
    });

    it('fails with a normal HTTP error before the first chunk', async () => {
      t.fake.enqueue({ kind: 'error', status: 503 });
      const res = await chat({ ...hello, stream: true });
      expect(res.status).toBe(502);
      expect(res.body.error.type).toBe('upstream_error');
    });

    it('ends a stream that breaks halfway with an error event and no [DONE]', async () => {
      t.fake.enqueue({ kind: 'cut', afterChunks: 1 });
      const res = await chat({
        ...hello,
        stream: true,
        messages: [{ role: 'user', content: 'one two three four five six' }],
      });
      expect(res.status).toBe(200);
      const events = sseEvents(res.text);
      expect(events).not.toContain('[DONE]');
      expect(events.at(-1)).toEqual({
        error: expect.objectContaining({
          type: 'upstream_error',
          code: 'stream_interrupted',
        }),
      });
    });
  });
});
