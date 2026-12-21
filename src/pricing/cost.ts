import type { Usage } from '../providers/provider.js';
import type { ModelPrice } from './prices.js';

/**
 * Money is stored as whole nano-dollars (1e-9 USD), never as floats.
 *
 * Why so small a unit: a price of $0.10 per million tokens is 0.1 micro-dollar
 * per token. A short call to a small model costs a few micro-dollars, so
 * rounding to micro-dollars would be off by more than 10% on exactly the
 * cheap calls routing sends work to. In nano-dollars the rounding error is
 * at most half a nano-dollar per call. A bigint column holds 9.2 million
 * dollars in nano-dollars, far more than one call or one month of one team.
 */
export const NANOS_PER_USD = 1_000_000_000;

/**
 * What one call cost, from its token counts and the model's price.
 *
 * A price per million tokens in dollars is the same number as a price per
 * token in micro-dollars, so price × 1000 is nano-dollars per token. Each
 * kind of token has its own rate: cache reads are cheap, cache writes dear.
 */
export function costNanos(usage: Usage, price: ModelPrice): number {
  const perToken = (usdPerMillion: number) => usdPerMillion * 1_000;
  const exact =
    usage.inputTokens * perToken(price.input) +
    usage.cachedInputTokens * perToken(price.cachedInput ?? price.input) +
    usage.cacheWriteTokens * perToken(price.cacheWrite ?? price.input) +
    usage.outputTokens * perToken(price.output);
  // Round once, at the end, so per-kind rounding errors don't add up.
  return Math.round(exact);
}

/** Nano-dollars as a dollar string for humans and headers: 0.000123456 */
export function formatUsd(nanos: number, decimals = 6): string {
  return (nanos / NANOS_PER_USD).toFixed(decimals);
}
