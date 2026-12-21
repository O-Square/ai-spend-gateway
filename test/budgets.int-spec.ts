import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertService } from '../src/alerts/alert.service.js';
import type { GatewayConfig } from '../src/config/gateway-config.js';
import { budgetCounters } from '../src/db/schema.js';
import {
  ACME_KEY,
  baseConfig,
  SUPPORT_TAGS,
  startTestApp,
  type TestApp,
} from './support/app.js';

/**
 * fake-large costs $4/M input and $20/M output, so 100 output tokens cost
 * 2,000,000 nano-dollars. The budgets here are a cent, so a few calls reach
 * them.
 */
function configWith(budget: object, limits = { maxOutputTokens: 100 }) {
  const config: GatewayConfig = baseConfig();
  const acme = config.tenants['acme']!;
  acme.limits = { maxInputTokens: 10_000, ...limits };
  acme.budgets = [
    {
      scope: { team: 'support' },
      monthlyUsd: 0.01, // 10,000,000 nano-dollars
      alertAt: 0.8,
      onCap: 'downgrade',
      hardCapAt: 1.2,
      owner: 'support-lead',
      ...budget,
    } as GatewayConfig['tenants'][string]['budgets'][number],
  ];
  return config;
}

describe('budgets per team', () => {
  let t: TestApp;
  let alerts: ReturnType<typeof vi.spyOn>;
  const start = async (config: GatewayConfig) => {
    t = await startTestApp({ config });
    alerts = vi.spyOn(t.app.get(AlertService), 'send');
  };
  afterEach(() => t.close());

  const chat = (body: object = {}) =>
    t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set(SUPPORT_TAGS)
      .send({
        model: 'fake-large',
        messages: [{ role: 'user', content: 'hi' }],
        ...body,
      });
  /** A call that spends exactly `outputTokens` × 20,000 nanos (plus no input). */
  const spend = (outputTokens: number) => {
    t.fake.enqueue({ kind: 'reply', usage: { inputTokens: 0, outputTokens } });
    return chat().expect(200);
  };
  const counter = async () => (await t.db.select().from(budgetCounters))[0]!;

  describe('settling', () => {
    beforeEach(() => start(configWith({})));

    it('adds the real cost to the counter and gives the reservation back', async () => {
      await spend(50); // 1,000,000 nanos
      expect(await counter()).toMatchObject({
        spentNanos: 1_000_000,
        reservedNanos: 0,
      });
      expect((await t.ledger()).at(-1)?.costNanos).toBe(1_000_000);
    });

    it('settles failed calls at zero', async () => {
      t.fake.enqueue({ kind: 'error', status: 500 });
      await chat().expect(502);
      expect(await counter()).toMatchObject({
        spentNanos: 0,
        reservedNanos: 0,
      });
    });

    it('caps output tokens per request in code', async () => {
      await chat({ max_completion_tokens: 50_000 }).expect(200);
      expect(t.fake.received[0]?.request.max_completion_tokens).toBe(100);
    });

    it('refuses a request whose input is over the limit', async () => {
      const res = await chat({
        messages: [{ role: 'user', content: 'x'.repeat(50_000) }],
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('input_too_large');
      expect(t.fake.received).toHaveLength(0);
    });

    it('shows this month\u2019s status per budget', async () => {
      await spend(400); // 8,000,000 nanos = 80%
      const res = await t.http
        .get('/v1/budgets')
        .set('Authorization', `Bearer ${ACME_KEY}`)
        .expect(200);
      expect(res.body.data).toEqual([
        expect.objectContaining({
          scope: 'team:support',
          owner: 'support-lead',
          budgetUsd: '0.01',
          spentUsd: '0.01',
          usedPercent: 80,
          state: 'alert',
          onCap: 'downgrade',
        }),
      ]);
    });
  });

  describe('the 80% alert', () => {
    beforeEach(() => start(configWith({})));

    it('goes to the owner once, on the call that crosses the line', async () => {
      await spend(300); // 60%
      expect(alerts).not.toHaveBeenCalled();
      await spend(100); // 80%
      expect(alerts).toHaveBeenCalledTimes(1);
      expect(alerts).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'alert',
          scope: 'team:support',
          owner: 'support-lead',
          usedPercent: 80,
        }),
      );
      await spend(10); // 81%
      expect(alerts).toHaveBeenCalledTimes(1);
    });
  });

  describe('at the cap, with onCap: downgrade', () => {
    beforeEach(() => start(configWith({ onCap: 'downgrade' })));

    it('falls back to the cheaper model instead of failing', async () => {
      await spend(450); // 90%; the next worst case (100 tokens, 2M) passes 100%
      const res = await chat().expect(200);
      expect(res.headers['x-gateway-downgraded-from']).toBe('fake-large');
      expect(res.body.model).toBe('fake-mid');
      expect(t.fake.received.at(-1)?.upstreamModel).toBe('fake-mid');
      expect((await t.ledger()).at(-1)).toMatchObject({
        requestedModel: 'fake-large',
        model: 'fake-mid',
        downgraded: true,
        status: 'ok',
      });
    });

    it('sends the cap alert once spend passes 100%', async () => {
      await spend(495); // 99%
      // Runs downgraded on fake-mid ($5/M out): 100 tokens = 500,000 nanos,
      // which takes the month to 104%.
      await spend(100);
      expect(alerts).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'cap', onCap: 'downgrade' }),
      );
    });

    it('stops even downgraded work at the hard cap', async () => {
      await spend(560); // 112%; next worst case goes past 120%
      const res = await chat();
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('budget_exceeded');
    });
  });

  describe('at the cap, with onCap: reject', () => {
    beforeEach(() => start(configWith({ onCap: 'reject' })));

    it('refuses with a 429 that SDKs will not retry, before any provider is called', async () => {
      await spend(450);
      const calls = t.fake.received.length;
      const res = await chat();
      expect(res.status).toBe(429);
      expect(res.headers['x-should-retry']).toBe('false');
      expect(res.body.error).toMatchObject({
        type: 'budget_exceeded',
        code: 'budget_exceeded',
      });
      expect(res.body.error.message).toContain('team:support');
      expect(t.fake.received).toHaveLength(calls);
      expect((await t.ledger()).at(-1)).toMatchObject({
        status: 'rejected',
        errorCode: 'budget_exceeded',
        costNanos: null,
      });
      // The refused call gave its reservation back.
      expect((await counter()).reservedNanos).toBe(0);
    });
  });

  describe('calls in flight', () => {
    beforeEach(() => start(configWith({ onCap: 'reject' })));

    it('count against the budget, so a burst cannot all slip under the cap', async () => {
      // Each call reserves its worst case (100 tokens: 2M + input). With a
      // 10M budget, only four can be in flight at once.
      for (let i = 0; i < 10; i++)
        t.fake.enqueue({
          kind: 'reply',
          delayMs: 100,
          usage: { outputTokens: 1 },
        });
      const results = await Promise.all(
        Array.from({ length: 10 }, () => chat()),
      );
      const allowed = results.filter((r) => r.status === 200).length;
      expect(allowed).toBeGreaterThan(0);
      expect(allowed).toBeLessThanOrEqual(4);
      expect(results.filter((r) => r.status === 429).length).toBe(10 - allowed);
      expect((await counter()).reservedNanos).toBe(0);
    });
  });

  it('leaves teams without a budget alone', async () => {
    await start(configWith({}));
    await t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set({ 'X-Gateway-Team': 'marketing', 'X-Gateway-Feature': 'x' })
      .send({
        model: 'fake-large',
        messages: [{ role: 'user', content: 'hi' }],
      })
      .expect(200);
    expect(await t.db.select().from(budgetCounters)).toEqual([]);
  });
});
