import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDataset } from '../src/evals/checks.js';
import { decideSwitch } from '../src/evals/decide.js';
import { runEval } from '../src/evals/runner.js';
import { ACME_KEY, startTestApp, type TestApp } from './support/app.js';

/**
 * The shipped dataset, run through the real gateway against the fake
 * models. The fake small model answers in 12 words and loses the order
 * number on most cases; the mid model keeps everything; so the check
 * should approve large -> mid and refuse large -> small.
 */
describe('the quality check before a model switch', () => {
  let t: TestApp;
  let baseUrl: string;
  const cases = parseDataset(
    readFileSync('evals/datasets/support-replies.jsonl', 'utf8'),
  );
  const run = (model: string) =>
    runEval(cases, {
      baseUrl,
      apiKey: ACME_KEY,
      model,
      team: 'ops',
      feature: 'eval:support-replies',
    });

  beforeAll(async () => {
    t = await startTestApp();
    await t.app.listen(0);
    baseUrl = `http://127.0.0.1:${(t.app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(() => t.close());

  it('ships a dataset of 20 real-looking cases, one of them critical', () => {
    expect(cases).toHaveLength(20);
    expect(cases.filter((c) => c.critical).map((c) => c.id)).toEqual([
      'refund-demand',
    ]);
  });

  it('approves moving the task to the mid model, 75% cheaper', async () => {
    const [large, mid] = [await run('fake-large'), await run('fake-mid')];
    const decision = decideSwitch(large, mid);
    expect(decision.current.passRate).toBe(1);
    expect(decision.candidate.passRate).toBe(1);
    expect(decision.switch).toBe(true);
    expect(decision.savingsPercent).toBeGreaterThan(70);
  });

  it('refuses moving it to the small model', async () => {
    const [large, small] = [await run('fake-large'), await run('fake-small')];
    const decision = decideSwitch(large, small);
    expect(decision.switch).toBe(false);
    expect(decision.candidate.passRate).toBe(0.25);
    expect(decision.reasons[0]).toMatch(/below the floor/);
    expect(
      small.results.find((r) => r.id === 'late-blender')?.failures,
    ).toEqual(['missing "4471"', 'missing "blender"']);
  });

  it('runs through the gateway, so eval traffic is tagged and costed', async () => {
    const rows = (await t.ledger()).filter(
      (r) => r.feature === 'eval:support-replies',
    );
    expect(rows.length).toBeGreaterThanOrEqual(80);
    expect(rows.every((r) => r.team === 'ops' && (r.costNanos ?? 0) > 0)).toBe(
      true,
    );
  });
});
