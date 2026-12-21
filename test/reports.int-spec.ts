import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { periodOf } from '../src/budgets/budget.service.js';
import { usageEvents } from '../src/db/schema.js';
import type { MonthlyReport } from '../src/reports/report.service.js';
import {
  ACME_KEY,
  baseConfig,
  GLOBEX_KEY,
  startTestApp,
  type TestApp,
} from './support/app.js';

/**
 * Prices (config/prices.json, fake provider):
 *   fake-small $0.10/M in, $0.50/M out
 *   fake-large $4/M in, $20/M out
 */
describe('the monthly report', () => {
  let t: TestApp;
  let report: MonthlyReport;
  const month = periodOf(new Date());

  beforeAll(async () => {
    const config = baseConfig();
    // A small output limit keeps each call's worst-case reservation small,
    // so these seed calls stay under the budget and none is downgraded.
    config.tenants['acme']!.limits = {
      maxInputTokens: 10_000,
      maxOutputTokens: 100,
    };
    config.tenants['acme']!.budgets = [
      {
        scope: { team: 'support' },
        monthlyUsd: 0.1,
        alertAt: 0.8,
        onCap: 'downgrade',
        hardCapAt: 1.2,
        owner: 'support-lead',
      },
    ];
    t = await startTestApp({ config });
    const call = (
      team: string,
      feature: string,
      body: object,
      usage: object,
      key = ACME_KEY,
    ) => {
      t.fake.enqueue({ kind: 'reply', usage });
      return t.http
        .post('/v1/chat/completions')
        .set('Authorization', `Bearer ${key}`)
        .set({ 'X-Gateway-Team': team, 'X-Gateway-Feature': feature })
        .send({ messages: [{ role: 'user', content: 'hi' }], ...body });
    };

    // support / reply-drafts: two calls on fake-large, 1,000 out each = $0.02 each
    for (let i = 0; i < 2; i++) {
      await call(
        'support',
        'reply-drafts',
        { model: 'fake-large' },
        { inputTokens: 0, outputTokens: 1_000 },
      ).expect(200);
    }
    // support / ticket-tags: one auto call routed to fake-small, 1,000 in = $0.0001
    await call(
      'support',
      'ticket-tags',
      { model: 'auto' },
      { inputTokens: 1_000, outputTokens: 0 },
    ).expect(200);
    // marketing: one call on fake-large, 500 out = $0.01
    await call(
      'marketing',
      'newsletter',
      { model: 'fake-large' },
      { inputTokens: 0, outputTokens: 500 },
    ).expect(200);
    // a failed call and a refused one
    t.fake.enqueue({ kind: 'error', status: 500 });
    await t.http
      .post('/v1/chat/completions')
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .set({ 'X-Gateway-Team': 'ops', 'X-Gateway-Feature': 'x' })
      .send({
        model: 'fake-large',
        messages: [{ role: 'user', content: 'hi' }],
      })
      .expect(502);
    // another tenant's call must not show up
    await call(
      'support',
      'reply-drafts',
      { model: 'fake-large' },
      { outputTokens: 5_000 },
      GLOBEX_KEY,
    ).expect(200);
    // last month's call must not show up either
    await t.db.insert(usageEvents).values({
      requestId: 'old',
      tenantId: 'acme',
      team: 'support',
      feature: 'reply-drafts',
      requestedModel: 'fake-large',
      provider: 'fake',
      model: 'fake-large',
      status: 'ok',
      httpStatus: 200,
      streamed: false,
      latencyMs: 1,
      outputTokens: 1_000_000,
      costNanos: 20_000_000_000,
      priceVersion: '2026-01-01',
      createdAt: new Date(Date.UTC(2020, 0, 15)),
    });

    const res = await t.http
      .get(`/v1/reports/monthly?month=${month}`)
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .expect(200);
    report = res.body as MonthlyReport;
  });
  afterAll(() => t.close());

  it('totals the month for the caller\u2019s tenant only', () => {
    expect(report).toMatchObject({
      tenantId: 'acme',
      month,
      currency: 'USD',
      priceVersions: ['2026-12-21'],
    });
    expect(report.totals).toMatchObject({
      calls: 5,
      okCalls: 4,
      failedCalls: 1,
      refusedCalls: 0,
      outputTokens: 2_500,
      costUsd: '0.050100',
    });
  });

  it('shows spend per team against its budget', () => {
    expect(report.spendByTeam).toEqual([
      {
        team: 'support',
        calls: 3,
        costUsd: '0.040100',
        budgetUsd: '0.10',
        usedPercent: 40.1,
      },
      {
        team: 'marketing',
        calls: 1,
        costUsd: '0.010000',
        budgetUsd: null,
        usedPercent: null,
      },
      {
        team: 'ops',
        calls: 1,
        costUsd: '0.000000',
        budgetUsd: null,
        usedPercent: null,
      },
    ]);
  });

  it('shows cost per task, from successful calls', () => {
    expect(report.costByFeature).toEqual([
      {
        feature: 'reply-drafts',
        calls: 2,
        costUsd: '0.040000',
        costPerCallUsd: '0.020000',
      },
      {
        feature: 'newsletter',
        calls: 1,
        costUsd: '0.010000',
        costPerCallUsd: '0.010000',
      },
      {
        feature: 'ticket-tags',
        calls: 1,
        costUsd: '0.000100',
        costPerCallUsd: '0.000100',
      },
    ]);
    expect(report.costByTaskType).toEqual([
      {
        task: 'simple',
        calls: 1,
        costUsd: '0.000100',
        costPerCallUsd: '0.000100',
      },
    ]);
  });

  it('ranks models by cost with their share', () => {
    expect(
      report.topModels.map((m) => [m.model, m.calls, m.sharePercent]),
    ).toEqual([
      ['fake-large', 4, 99.8],
      ['fake-small', 1, 0.2],
    ]);
  });

  it('reports budget status from the ledger', () => {
    expect(report.budgets).toEqual([
      {
        scope: 'team:support',
        owner: 'support-lead',
        budgetUsd: '0.10',
        spentUsd: '0.04',
        usedPercent: 40.1,
        state: 'ok',
      },
    ]);
  });

  it('recomputes the month from tokens with today\u2019s prices', () => {
    expect(report.recomputed).toEqual({
      priceVersion: '2026-12-21',
      costUsd: '0.050100',
      differenceUsd: '0.000000',
      unpricedModels: [],
    });
  });

  it('also answers as text and CSV', async () => {
    const text = await t.http
      .get(`/v1/reports/monthly?month=${month}&format=text`)
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .expect(200);
    expect(text.text).toContain('Spend per team');
    expect(text.text).toContain('Total: $0.050100 over 5 calls');

    const csv = await t.http
      .get(`/v1/reports/monthly?month=${month}&format=csv`)
      .set('Authorization', `Bearer ${ACME_KEY}`)
      .expect(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(
      '# spend_by_team\nteam,calls,costUsd,budgetUsd,usedPercent\nsupport,3,0.040100,0.10,40.1',
    );
  });

  it('refuses a malformed month', async () => {
    const res = await t.http
      .get('/v1/reports/monthly?month=2026-13')
      .set('Authorization', `Bearer ${ACME_KEY}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_month');
  });
});
