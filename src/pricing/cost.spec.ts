import { describe, expect, it } from 'vitest';
import { ZERO_USAGE } from '../providers/provider.js';
import { costNanos, formatUsd, NANOS_PER_USD } from './cost.js';

const usage = (u: Partial<typeof ZERO_USAGE>) => ({ ...ZERO_USAGE, ...u });

describe('costNanos', () => {
  it('prices a million input tokens at the list price', () => {
    expect(
      costNanos(usage({ inputTokens: 1_000_000 }), { input: 2, output: 10 }),
    ).toBe(2 * NANOS_PER_USD);
  });

  it('prices input and output separately', () => {
    // 1,000 in at $2/M = $0.002, 500 out at $10/M = $0.005
    expect(
      costNanos(usage({ inputTokens: 1_000, outputTokens: 500 }), {
        input: 2,
        output: 10,
      }),
    ).toBe(7_000_000);
  });

  it('charges cached input at the cached rate', () => {
    const price = { input: 2, cachedInput: 0.1, output: 10 };
    // 800 uncached at $2/M = 1,600,000 nanos; 200 cached at $0.10/M = 20,000 nanos
    expect(
      costNanos(usage({ inputTokens: 800, cachedInputTokens: 200 }), price),
    ).toBe(1_620_000);
  });

  it('charges cache writes at the write rate', () => {
    const price = { input: 2, cacheWrite: 2.5, output: 10 };
    expect(costNanos(usage({ cacheWriteTokens: 1_000 }), price)).toBe(
      2_500_000,
    );
  });

  it('falls back to the input price when a provider has no cache prices', () => {
    expect(
      costNanos(usage({ cachedInputTokens: 1_000, cacheWriteTokens: 1_000 }), {
        input: 1,
        output: 5,
      }),
    ).toBe(2_000_000);
  });

  it('keeps tiny calls to tiny models accurate', () => {
    // 37 tokens in and 12 out on a $0.10/$0.50 model: 3,700 + 6,000 nanos.
    // In micro-dollars that would round to 10 µ$, close enough to hide
    // nothing but wrong by 4% on every such call.
    expect(
      costNanos(usage({ inputTokens: 37, outputTokens: 12 }), {
        input: 0.1,
        output: 0.5,
      }),
    ).toBe(9_700);
  });

  it('rounds once, at the end', () => {
    // 3 tokens at $0.0375/M = 112.5 nanos -> 113 (not 3 × round(37.5) = 114)
    expect(
      costNanos(usage({ inputTokens: 3 }), { input: 0.0375, output: 0 }),
    ).toBe(113);
  });

  it('costs nothing without tokens', () => {
    expect(costNanos(ZERO_USAGE, { input: 5, output: 25 })).toBe(0);
  });
});

describe('formatUsd', () => {
  it('formats nano-dollars as dollars', () => {
    expect(formatUsd(9_700)).toBe('0.000010');
    expect(formatUsd(9_700, 9)).toBe('0.000009700');
    expect(formatUsd(2 * NANOS_PER_USD, 2)).toBe('2.00');
  });
});
