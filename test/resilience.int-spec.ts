import { afterEach, describe, expect, it } from 'vitest';
import type {
  GatewayConfig,
  ResilienceConfig,
} from '../src/config/gateway-config.js';
import { ResilienceService } from '../src/resilience/resilience.service.js';
import {
  ACME_KEY,
  baseConfig,
  sseEvents,
  streamedText,
  SUPPORT_TAGS,
  startTestApp,
  type TestApp,
} from './support/app.js';

function configWith(resilience: Partial<ResilienceConfig>): GatewayConfig {
  const config = baseConfig();
  config.models['fake-large']!.fallbacks = ['backup-large'];
  config.resilience = {
    ...config.resilience,
    maxRetries: 2,
    baseDelayMs: 1,
    maxDelayMs: 5,
    maxRetryAfterMs: 50,
    ...resilience,
  };
  return config;
}

describe('fallback, retries and the circuit breaker', () => {
  let t: TestApp;
  const start = async (
    resilience: Partial<ResilienceConfig> = {},
    env?: Record<string, string>,
  ) => {
    t = await startTestApp({ config: configWith(resilience), env });
  };
  afterEach(() => t.close());

  const chat = (body: object = {}) =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set(SUPPORT_TAGS)
      .send({
        model: 'fake-large',
        messages: [{ role: 'user', content: 'Hello there' }],
        ...body,
      });
  const last = async () => (await t.ledger()).at(-1)!;

  describe('retries', () => {
    it('retries a provider hiccup on the same provider', async () => {
      await start();
      t.fake.enqueue({ kind: 'error', status: 503 });
      const res = await chat().expect(200);
      expect(res.body.model).toBe('fake-large');
      expect(t.fake.received).toHaveLength(2);
      expect(t.backup.received).toHaveLength(0);
      expect(await last()).toMatchObject({
        status: 'ok',
        attempts: 2,
        fallback: false,
      });
    });

    it('retries timeouts', async () => {
      await start({}, { PROVIDER_TIMEOUT_MS: '100' });
      t.fake.enqueue({ kind: 'hang' });
      await chat().expect(200);
      expect(await last()).toMatchObject({ attempts: 2, provider: 'fake' });
    });

    it('does not retry a request the provider rejected as invalid', async () => {
      await start();
      t.fake.enqueue({ kind: 'error', status: 400, message: 'bad request' });
      const res = await chat();
      expect(res.status).toBe(400);
      expect(t.fake.received).toHaveLength(1);
      expect(t.backup.received).toHaveLength(0);
    });
  });

  describe('fallback', () => {
    it('moves to the next model once retries are used up', async () => {
      await start();
      t.fake.enqueue(
        { kind: 'error', status: 500 },
        { kind: 'error', status: 500 },
        { kind: 'error', status: 500 },
      );
      const res = await chat().expect(200);
      expect(res.body.model).toBe('backup-large');
      expect(res.headers['x-gateway-fallback']).toBe('true');
      expect(await last()).toMatchObject({
        status: 'ok',
        provider: 'fake-backup',
        model: 'backup-large',
        attempts: 4,
        fallback: true,
      });
    });

    it('skips retries when the provider will not serve this request (bad key)', async () => {
      await start();
      t.fake.enqueue({ kind: 'error', status: 401 });
      await chat().expect(200);
      expect(t.fake.received).toHaveLength(1);
      expect(await last()).toMatchObject({
        provider: 'fake-backup',
        attempts: 2,
      });
    });

    it('asks the next provider instead of waiting out a long Retry-After', async () => {
      await start({ maxRetryAfterMs: 50 });
      t.fake.enqueue({ kind: 'error', status: 429, retryAfterSeconds: 30 });
      await chat().expect(200);
      expect(t.fake.received).toHaveLength(1);
      expect((await last()).provider).toBe('fake-backup');
    });

    it('answers 502 when every model failed', async () => {
      await start({ maxRetries: 0 });
      t.fake.enqueue({ kind: 'error', status: 500 });
      t.backup.enqueue({ kind: 'error', status: 500 });
      const res = await chat();
      expect(res.status).toBe(502);
      expect(await last()).toMatchObject({ status: 'error', attempts: 2 });
    });

    it('falls back for auto calls along the task list', async () => {
      await start({ maxRetries: 0 });
      t.fake.enqueue({ kind: 'error', status: 503 });
      const res = await chat({ model: 'auto' }).expect(200);
      expect(res.body.model).toBe('backup-mid');
    });
  });

  describe('the retry budget', () => {
    it('stops retrying once retries would exceed their share of traffic', async () => {
      // One token to start, nothing earned: one retry, ever.
      await start({ retryBudget: { ratio: 0, maxTokens: 1 } });
      t.fake.enqueue({ kind: 'error', status: 503 });
      await chat().expect(200); // retried on fake
      expect(t.fake.received).toHaveLength(2);

      t.fake.reset();
      t.fake.enqueue({ kind: 'error', status: 503 });
      await chat().expect(200); // no token left: straight to the backup
      expect(t.fake.received).toHaveLength(1);
      expect((await last()).provider).toBe('fake-backup');
    });
  });

  describe('the circuit breaker', () => {
    it('stops calling a failing provider, then tries it again after the cool-down', async () => {
      await start({
        maxRetries: 0,
        breaker: { failureThreshold: 2, openMs: 100 },
      });
      const breaker = t.app.get(ResilienceService).breaker('fake');

      t.fake.enqueue(
        { kind: 'error', status: 500 },
        { kind: 'error', status: 500 },
      );
      await chat().expect(200);
      await chat().expect(200);
      expect(breaker.state).toBe('open');

      // Open: the failing provider is not even called.
      await chat().expect(200);
      expect(t.fake.received).toHaveLength(2);
      expect((await last()).provider).toBe('fake-backup');

      // After the cool-down, one trial call goes through and closes it.
      await new Promise((resolve) => setTimeout(resolve, 110));
      await chat().expect(200);
      expect(t.fake.received).toHaveLength(3);
      expect((await last()).provider).toBe('fake');
      expect(breaker.state).toBe('closed');
    });

    it('answers 503 with Retry-After when every provider is resting', async () => {
      await start({
        maxRetries: 0,
        breaker: { failureThreshold: 1, openMs: 5_000 },
      });
      t.fake.enqueue({ kind: 'error', status: 500 });
      t.backup.enqueue({ kind: 'error', status: 500 });
      await chat().expect(502);

      const res = await chat();
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('providers_unavailable');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('does not count invalid requests against the provider', async () => {
      await start({
        maxRetries: 0,
        breaker: { failureThreshold: 1, openMs: 5_000 },
      });
      t.fake.enqueue({ kind: 'error', status: 400 });
      await chat().expect(400);
      expect(t.app.get(ResilienceService).breaker('fake').state).toBe('closed');
    });
  });

  describe('streams', () => {
    it('retries and falls back before the first chunk', async () => {
      await start({ maxRetries: 0 });
      t.fake.enqueue({ kind: 'error', status: 503 });
      const res = await chat({ stream: true }).expect(200);
      const events = sseEvents(res.text);
      expect(events.at(-1)).toBe('[DONE]');
      expect(streamedText(events)).toBe('Echo: Hello there');
      expect((await last()).provider).toBe('fake-backup');
    });

    it('never retries once the answer has started', async () => {
      await start();
      t.fake.enqueue({ kind: 'cut', afterChunks: 1 });
      const res = await chat({ stream: true });
      expect(sseEvents(res.text)).not.toContain('[DONE]');
      expect(t.fake.received).toHaveLength(1);
      expect(t.backup.received).toHaveLength(0);
      expect(await last()).toMatchObject({ status: 'stream_cut', attempts: 1 });
    });
  });
});
