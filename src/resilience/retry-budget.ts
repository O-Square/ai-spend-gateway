/**
 * A retry budget for one provider: retries may add at most a fixed share
 * of extra traffic on top of normal requests.
 *
 * Retries are good for blips and terrible for outages. When a provider is
 * down, three retries per request triple the load on it at the worst
 * moment (a retry storm). The budget is a token bucket: every request
 * earns `ratio` of a token, every retry spends a whole one. With a ratio of
 * 0.2, retries can't exceed 20% of requests, however bad things get. A
 * small starting balance lets a quiet gateway still retry its first blip.
 */
export interface RetryBudgetOptions {
  /** Tokens earned per request: the share of retries allowed. */
  ratio: number;
  /** Most tokens the bucket holds (and starts with). */
  maxTokens: number;
}

export class RetryBudget {
  private tokens: number;

  constructor(private readonly options: RetryBudgetOptions) {
    this.tokens = options.maxTokens;
  }

  get balance(): number {
    return this.tokens;
  }

  /** Call once per first attempt (not per retry). */
  onRequest(): void {
    this.tokens = Math.min(
      this.options.maxTokens,
      this.tokens + this.options.ratio,
    );
  }

  /** Spends a token if one is there. False: no retry, go to the next candidate. */
  tryRetry(): boolean {
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
