import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ACME_KEY,
  baseConfig,
  SUPPORT_TAGS,
  startTestApp,
  type TestApp,
} from './support/app.js';

describe('routing by task type', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => t.fake.reset());

  const chat = (headers: Record<string, string> = {}, model = 'auto') =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set({ ...SUPPORT_TAGS, ...headers })
      .send({
        model,
        messages: [{ role: 'user', content: 'Tag this ticket' }],
      });
  const last = async () => (await t.ledger()).at(-1)!;

  it('sends simple work to the small model', async () => {
    const res = await chat({ 'X-Gateway-Task': 'simple' }).expect(200);
    expect(res.body.model).toBe('fake-small');
    expect(res.headers['x-gateway-task']).toBe('simple');
    expect(t.fake.received[0]?.upstreamModel).toBe('fake-small');
    expect(await last()).toMatchObject({
      requestedModel: 'auto',
      model: 'fake-small',
      task: 'simple',
    });
  });

  it('sends hard work to the large model', async () => {
    const res = await chat({ 'X-Gateway-Task': 'hard' }).expect(200);
    expect(res.body.model).toBe('fake-large');
  });

  it('uses the feature\u2019s usual task when the app sends none', async () => {
    const res = await chat({ 'X-Gateway-Feature': 'ticket-tags' }).expect(200);
    expect(res.body.model).toBe('fake-small');
  });

  it('uses the default task otherwise', async () => {
    const res = await chat().expect(200);
    expect(res.body.model).toBe('fake-mid');
    expect((await last()).task).toBe('standard');
  });

  it('never overrides a model the app named', async () => {
    const res = await chat({ 'X-Gateway-Task': 'simple' }, 'fake-large').expect(
      200,
    );
    expect(res.body.model).toBe('fake-large');
    expect((await last()).task).toBeNull();
  });

  it('refuses an unknown task', async () => {
    const res = await chat({ 'X-Gateway-Task': 'urgent' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_task');
  });
});

describe('routing and budgets', () => {
  it('runs hard work as standard when the team is at its cap', async () => {
    const config = baseConfig();
    const acme = config.tenants['acme']!;
    acme.limits = { maxInputTokens: 10_000, maxOutputTokens: 100 };
    acme.budgets = [
      {
        scope: { team: 'support' },
        monthlyUsd: 0.01,
        alertAt: 0.8,
        onCap: 'downgrade',
        hardCapAt: 1.2,
      },
    ];
    const t = await startTestApp({ config });
    try {
      const chat = () =>
        t.http
          .post('/v1/chat/completions')
          .set('Authorization', `Bearer ${ACME_KEY}`)
          .set({ ...SUPPORT_TAGS, 'X-Gateway-Task': 'hard' })
          .send({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] });
      t.fake.enqueue({
        kind: 'reply',
        usage: { inputTokens: 0, outputTokens: 450 },
      });
      await chat().expect(200); // 90% of the budget on fake-large

      const res = await chat().expect(200);
      expect(res.headers['x-gateway-downgraded-from']).toBe('fake-large');
      expect(res.headers['x-gateway-task']).toBe('standard');
      expect(res.body.model).toBe('fake-mid');
    } finally {
      await t.close();
    }
  });
});
