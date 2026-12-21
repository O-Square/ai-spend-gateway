import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InvalidGatewayConfigError } from '../src/config/gateway-config.js';
import {
  ACME_KEY,
  baseConfig,
  SUPPORT_TAGS,
  startTestApp,
  type TestApp,
} from './support/app.js';

describe('cost per call', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => t.fake.reset());

  const chat = (body: object) =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set(SUPPORT_TAGS)
      .send({ messages: [{ role: 'user', content: 'hi' }], ...body });
  const last = async () => (await t.ledger()).at(-1)!;

  it('prices each call from the dated price table and records the version', async () => {
    // fake-large: $4/M in, $0.40/M cached, $20/M out (config/prices.json)
    t.fake.enqueue({
      kind: 'reply',
      usage: { inputTokens: 1_000, cachedInputTokens: 500, outputTokens: 200 },
    });
    const res = await chat({ model: 'fake-large' }).expect(200);
    // 1,000 × 4,000 + 500 × 400 + 200 × 20,000 nano-dollars
    expect(await last()).toMatchObject({
      costNanos: 8_200_000,
      priceVersion: '2026-12-21',
    });
    expect(res.headers['x-gateway-cost-usd']).toBe('0.008200000');
  });

  it('prices by the upstream model under the provider that served it', async () => {
    t.backup.enqueue({
      kind: 'reply',
      usage: { inputTokens: 1_000, outputTokens: 0 },
    });
    await chat({ model: 'backup-large' }).expect(200);
    expect((await last()).costNanos).toBe(4_000_000);
  });

  it('prices streamed calls from their reported usage', async () => {
    t.fake.enqueue({
      kind: 'reply',
      usage: { inputTokens: 100, outputTokens: 10 },
    });
    await chat({ model: 'fake-small', stream: true }).expect(200);
    // fake-small: $0.10/M in, $0.50/M out
    expect((await last()).costNanos).toBe(15_000);
  });

  it('prices a failed call at zero, and a refused one not at all', async () => {
    t.fake.enqueue({ kind: 'error', status: 500 });
    await chat({ model: 'fake-large' }).expect(502);
    expect((await last()).costNanos).toBe(0);

    await chat({ model: 'not-in-catalog' }).expect(404);
    expect(await last()).toMatchObject({ costNanos: null, priceVersion: null });
  });
});

describe('boot checks', () => {
  it('refuses to start with a model the price table does not know', async () => {
    const config = baseConfig();
    config.models['mystery'] = { provider: 'fake', fallbacks: [] };
    await expect(startTestApp({ config })).rejects.toThrow(
      InvalidGatewayConfigError,
    );
    await expect(startTestApp({ config })).rejects.toThrow(/mystery/);
  });
});
