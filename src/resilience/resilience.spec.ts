import { describe, expect, it } from 'vitest';
import { ProviderError } from '../providers/provider.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { backoffDelay, classify, retryDelay } from './retry.js';
import { RetryBudget } from './retry-budget.js';

const http = (status: number, retryAfterMs?: number) =>
  new ProviderError('p', 'http', `HTTP ${status}`, status, retryAfterMs);

describe('classify', () => {
  it.each([408, 409, 429, 500, 502, 503, 529])('retries HTTP %i', (status) => {
    expect(classify(http(status))).toBe('retry');
  });

  it.each([401, 403, 404])('goes to the next provider on HTTP %i', (status) => {
    expect(classify(http(status))).toBe('fallback');
  });

  it.each([400, 413, 422])(
    'fails at once on HTTP %i: the request is the problem',
    (status) => {
      expect(classify(http(status))).toBe('fail');
    },
  );

  it('retries timeouts, network errors and cut streams', () => {
    for (const kind of ['timeout', 'network', 'stream_cut'] as const) {
      expect(classify(new ProviderError('p', kind, kind))).toBe('retry');
    }
  });

  it('gives up when the client left', () => {
    expect(classify(new ProviderError('p', 'aborted', 'aborted'))).toBe('fail');
  });

  it('fails on anything that is not a provider error', () => {
    expect(classify(new Error('bug'))).toBe('fail');
  });
});

describe('backoff', () => {
  const options = { baseDelayMs: 100, maxDelayMs: 1_000 };

  it('grows exponentially, capped', () => {
    const top = () => 0.999_999;
    expect(backoffDelay(0, options, top)).toBe(99);
    expect(backoffDelay(2, options, top)).toBe(399);
    expect(backoffDelay(10, options, top)).toBe(999);
  });

  it('is jittered over the whole range, down to zero', () => {
    expect(backoffDelay(3, options, () => 0)).toBe(0);
    expect(backoffDelay(3, options, () => 0.5)).toBe(400);
  });

  it('waits at least what Retry-After asks', () => {
    expect(
      retryDelay(
        0,
        http(429, 2_000),
        { ...options, maxRetryAfterMs: 5_000 },
        () => 0,
      ),
    ).toBe(2_000);
  });

  it('does not retry when Retry-After asks for too long', () => {
    expect(
      retryDelay(0, http(429, 60_000), { ...options, maxRetryAfterMs: 5_000 }),
    ).toBeUndefined();
  });
});

describe('RetryBudget', () => {
  it('starts with a small balance so a quiet gateway can retry a blip', () => {
    const budget = new RetryBudget({ ratio: 0.2, maxTokens: 2 });
    expect(budget.tryRetry()).toBe(true);
    expect(budget.tryRetry()).toBe(true);
    expect(budget.tryRetry()).toBe(false);
  });

  it('allows retries for at most ratio × requests once the balance is spent', () => {
    const budget = new RetryBudget({ ratio: 0.2, maxTokens: 2 });
    budget.tryRetry();
    budget.tryRetry();
    let retries = 0;
    for (let i = 0; i < 100; i++) {
      budget.onRequest();
      if (budget.tryRetry()) retries++;
    }
    expect(retries).toBe(20);
  });

  it('never holds more than its maximum', () => {
    const budget = new RetryBudget({ ratio: 1, maxTokens: 3 });
    for (let i = 0; i < 10; i++) budget.onRequest();
    expect(budget.balance).toBe(3);
  });
});

describe('CircuitBreaker', () => {
  const setup = () => {
    let now = 0;
    const breaker = new CircuitBreaker(
      { failureThreshold: 3, openMs: 1_000 },
      () => now,
    );
    return { breaker, advance: (ms: number) => (now += ms) };
  };

  it('opens after N failures in a row', () => {
    const { breaker } = setup();
    breaker.onFailure();
    breaker.onFailure();
    expect(breaker.state).toBe('closed');
    breaker.onFailure();
    expect(breaker.state).toBe('open');
    expect(breaker.tryAcquire()).toBe(false);
  });

  it('forgets failures after a success', () => {
    const { breaker } = setup();
    breaker.onFailure();
    breaker.onFailure();
    breaker.onSuccess();
    breaker.onFailure();
    expect(breaker.state).toBe('closed');
  });

  it('lets exactly one trial through after the cool-down', () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.onFailure();
    advance(999);
    expect(breaker.tryAcquire()).toBe(false);
    expect(breaker.retryInMs).toBe(1);
    advance(1);
    expect(breaker.state).toBe('half_open');
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
  });

  it('closes when the trial succeeds', () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.onFailure();
    advance(1_000);
    breaker.tryAcquire();
    breaker.onSuccess();
    expect(breaker.state).toBe('closed');
    expect(breaker.tryAcquire()).toBe(true);
  });

  it('opens again, for a full cool-down, when the trial fails', () => {
    const { breaker, advance } = setup();
    for (let i = 0; i < 3; i++) breaker.onFailure();
    advance(1_000);
    breaker.tryAcquire();
    breaker.onFailure();
    expect(breaker.state).toBe('open');
    advance(500);
    expect(breaker.state).toBe('open');
  });
});
