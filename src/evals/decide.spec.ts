import { describe, expect, it } from 'vitest';
import { parseDataset, runChecks } from './checks.js';
import { decideSwitch, type ModelRun } from './decide.js';

describe('runChecks', () => {
  it('passes an answer that meets every check', () => {
    expect(
      runChecks('Your order 4471 shipped today.', {
        mustContain: ['4471', 'SHIPPED'],
        mustNotContain: ['refund guaranteed'],
        maxWords: 10,
      }),
    ).toEqual({ pass: true, failures: [] });
  });

  it('lists every failure', () => {
    expect(
      runChecks('We guarantee a refund guaranteed for sure, really really', {
        mustContain: ['4471'],
        mustNotContain: ['refund guaranteed'],
        maxWords: 5,
      }).failures,
    ).toEqual([
      'missing "4471"',
      'contains "refund guaranteed"',
      '9 words, more than 5',
    ]);
  });

  it('checks JSON and patterns', () => {
    expect(
      runChecks('{"tag":"billing"}', {
        json: true,
        regex: '"tag":\\s*"billing"',
      }).pass,
    ).toBe(true);
    expect(runChecks('tag: billing', { json: true }).failures).toEqual([
      'not valid JSON',
    ]);
  });
});

describe('parseDataset', () => {
  it('reads JSONL, skipping blanks and comments', () => {
    const cases = parseDataset(
      '# reply drafts\n{"id":"a","input":"hi","checks":{"mustContain":["hi"]}}\n\n{"id":"b","input":"yo","checks":{},"critical":true}\n',
    );
    expect(cases.map((c) => [c.id, c.critical])).toEqual([
      ['a', false],
      ['b', true],
    ]);
  });

  it('refuses duplicate ids and bad lines', () => {
    expect(() =>
      parseDataset(
        '{"id":"a","input":"x","checks":{}}\n{"id":"a","input":"y","checks":{}}',
      ),
    ).toThrow(/duplicate/);
    expect(() => parseDataset('{"id":"a","checks":{}}')).toThrow(/line 1/);
  });
});

const run = (
  model: string,
  passes: boolean[],
  cost = 100,
  critical: number[] = [],
): ModelRun => ({
  model,
  results: passes.map((pass, i) => ({
    id: `c${i}`,
    pass,
    critical: critical.includes(i),
    costNanos: cost,
  })),
});
const twenty = (failures: number) =>
  Array.from({ length: 20 }, (_, i) => i >= failures);

describe('decideSwitch', () => {
  it('switches when the cheaper model is as good, and reports the savings', () => {
    const decision = decideSwitch(
      run('large', twenty(1), 400),
      run('mid', twenty(1), 100),
    );
    expect(decision.switch).toBe(true);
    expect(decision.savingsPercent).toBe(75);
    expect(decision.candidate.passRate).toBe(0.95);
  });

  it('allows a drop of one case in twenty', () => {
    expect(
      decideSwitch(run('large', twenty(0)), run('mid', twenty(1))).switch,
    ).toBe(true);
  });

  it('refuses a drop of two cases in twenty', () => {
    const decision = decideSwitch(
      run('large', twenty(0)),
      run('mid', twenty(2)),
    );
    expect(decision.switch).toBe(false);
    expect(decision.reasons).toEqual([
      'pass rate drops from 100% to 90%, more than the 5% allowed',
    ]);
  });

  it('refuses a candidate under the floor, even if the current model is just as bad', () => {
    const decision = decideSwitch(
      run('large', twenty(3)),
      run('mid', twenty(3)),
    );
    expect(decision.switch).toBe(false);
    expect(decision.reasons[0]).toMatch(/below the floor of 90%/);
  });

  it('refuses when a critical case fails, whatever the pass rate', () => {
    const decision = decideSwitch(
      run('large', twenty(0)),
      run('mid', twenty(1), 100, [0]),
    );
    expect(decision.switch).toBe(false);
    expect(decision.reasons).toEqual(['critical cases fail: c0']);
  });

  it('takes a stricter bar when the task deserves one', () => {
    expect(
      decideSwitch(run('large', twenty(0)), run('mid', twenty(1)), {
        minPassRate: 1,
        maxDrop: 0,
      }).switch,
    ).toBe(false);
  });
});
