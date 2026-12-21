import { ProviderError } from '../providers/provider.js';

/**
 * What to do after a provider call failed:
 * - retry: the same provider may well answer next time (overloaded,
 *   rate-limited, a blip). Try again after a pause, then the next candidate.
 * - fallback: this provider won't answer this request (bad key, unknown
 *   model there). Don't retry; go straight to the next candidate.
 * - fail: the request itself is the problem (too long, malformed), or the
 *   client left. Another provider won't help; answer now.
 */
export type FailureAction = 'retry' | 'fallback' | 'fail';

export function classify(error: unknown): FailureAction {
  if (!(error instanceof ProviderError)) return 'fail';
  switch (error.kind) {
    case 'timeout':
    case 'network':
    case 'stream_cut':
      return 'retry';
    case 'aborted':
      return 'fail';
    case 'http': {
      const status = error.status ?? 0;
      if (status === 408 || status === 409 || status === 429 || status >= 500) {
        return 'retry';
      }
      if (status === 401 || status === 403 || status === 404) return 'fallback';
      return 'fail';
    }
  }
}

export interface BackoffOptions {
  baseDelayMs: number;
  maxDelayMs: number;
}

/**
 * Exponential backoff with full jitter: a random wait between 0 and
 * base × 2^attempt (capped). The randomness matters more than the curve:
 * without it, every client that failed at the same moment retries at the
 * same moment, and the provider gets hit by the same wave again.
 */
export function backoffDelay(
  attempt: number,
  options: BackoffOptions,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(
    options.maxDelayMs,
    options.baseDelayMs * 2 ** attempt,
  );
  return Math.floor(random() * ceiling);
}

/**
 * The pause before the next try. A provider that says Retry-After gets at
 * least that, but only up to a point: past `maxRetryAfterMs` waiting is
 * worse than asking the next provider, so the answer is "don't retry".
 */
export function retryDelay(
  attempt: number,
  error: unknown,
  options: BackoffOptions & { maxRetryAfterMs: number },
  random: () => number = Math.random,
): number | undefined {
  const jittered = backoffDelay(attempt, options, random);
  const retryAfter =
    error instanceof ProviderError ? error.retryAfterMs : undefined;
  if (retryAfter === undefined) return jittered;
  if (retryAfter > options.maxRetryAfterMs) return undefined;
  return Math.max(jittered, retryAfter);
}
