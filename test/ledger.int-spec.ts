import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ACME_KEY,
  GLOBEX_KEY,
  SUPPORT_TAGS,
  startTestApp,
  type TestApp,
} from './support/app.js';

describe('tags and the usage ledger', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => t.fake.reset());

  const hello = {
    model: 'fake-large',
    messages: [{ role: 'user', content: 'Where is my order 1234?' }],
  };
  const chat = (
    body: object,
    headers: Record<string, string> = SUPPORT_TAGS,
    key = ACME_KEY,
  ) =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${key}`)
      .set(headers)
      .send(body);
  const last = async () => (await t.ledger()).at(-1)!;

  it('records one row per call with tenant, tags, model and tokens', async () => {
    t.fake.enqueue({
      kind: 'reply',
      text: 'Shipped yesterday.',
      usage: { inputTokens: 120, cachedInputTokens: 30, outputTokens: 8 },
    });
    const res = await chat(hello, {
      ...SUPPORT_TAGS,
      'X-Gateway-Customer': 'cus_42',
    }).expect(200);

    expect(await last()).toMatchObject({
      requestId: res.headers['x-gateway-request-id'],
      tenantId: 'acme',
      team: 'support',
      feature: 'reply-drafts',
      customer: 'cus_42',
      requestedModel: 'fake-large',
      provider: 'fake',
      model: 'fake-large',
      status: 'ok',
      httpStatus: 200,
      streamed: false,
      inputTokens: 120,
      cachedInputTokens: 30,
      outputTokens: 8,
      tokensEstimated: false,
    });
  });

  it('stores no prompt or answer text', async () => {
    await chat(hello).expect(200);
    const row = JSON.stringify(await last());
    expect(row).not.toContain('order 1234');
    expect(row).not.toContain('Echo');
  });

  it('keeps the caller request id when it sends one', async () => {
    await chat(hello, { ...SUPPORT_TAGS, 'X-Request-Id': 'req-abc-1' }).expect(
      200,
    );
    expect((await last()).requestId).toBe('req-abc-1');
  });

  it('refuses an untagged call before it reaches a provider', async () => {
    const res = await chat(hello, { 'X-Gateway-Team': 'support' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('missing_tag');
    expect(t.fake.received).toHaveLength(0);
  });

  it('refuses an email address as a customer tag', async () => {
    const res = await chat(hello, {
      ...SUPPORT_TAGS,
      'X-Gateway-Customer': 'jane@example.com',
    });
    expect(res.body.error.code).toBe('invalid_tag');
  });

  it('marks untagged calls for tenants that do not require tags', async () => {
    await chat(hello, {}, GLOBEX_KEY).expect(200);
    expect(await last()).toMatchObject({
      tenantId: 'globex',
      team: 'untagged',
      feature: 'untagged',
    });
  });

  it('records failures too, with no tokens', async () => {
    t.fake.enqueue({ kind: 'error', status: 500 });
    await chat(hello).expect(502);
    expect(await last()).toMatchObject({
      status: 'error',
      httpStatus: 502,
      errorCode: 'upstream_error',
      outputTokens: 0,
    });
  });

  it('records a refused model as rejected, with no provider', async () => {
    await chat({ ...hello, model: 'nope' }).expect(404);
    expect(await last()).toMatchObject({
      status: 'rejected',
      provider: null,
      errorCode: 'model_not_found',
    });
  });

  it('records stream usage from the provider', async () => {
    t.fake.enqueue({
      kind: 'reply',
      text: 'one two three',
      usage: { inputTokens: 50, outputTokens: 3 },
    });
    await chat({ ...hello, stream: true }).expect(200);
    expect(await last()).toMatchObject({
      status: 'ok',
      streamed: true,
      inputTokens: 50,
      outputTokens: 3,
    });
  });

  it('estimates the tokens of a stream cut before its usage arrived', async () => {
    t.fake.enqueue({ kind: 'cut', afterChunks: 2 });
    await chat({ ...hello, stream: true }).expect(200);
    const row = await last();
    expect(row).toMatchObject({
      status: 'stream_cut',
      errorCode: 'stream_interrupted',
      tokensEstimated: true,
    });
    expect(row.inputTokens).toBeGreaterThan(0);
    expect(row.outputTokens).toBeGreaterThan(0);
  });

  it('refuses to change or delete a ledger row, even for the gateway itself', async () => {
    await chat(hello).expect(200);
    await expect(
      t.db.execute(sql`update usage_events set output_tokens = 0`),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/append-only/) },
    });
    await expect(
      t.db.execute(sql`delete from usage_events`),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/append-only/) },
    });
    await expect(
      t.db.execute(sql`truncate usage_events`),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/append-only/) },
    });
  });
});
