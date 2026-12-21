/**
 * A circuit breaker for one provider.
 *
 *   closed ──(N failures in a row)──▶ open ──(cool-down over)──▶ half-open
 *     ▲                                 ▲                            │
 *     └──────────(trial succeeds)───────┼────────────────────────────┤
 *                                       └──────(trial fails)─────────┘
 *
 * Closed: calls go through; consecutive failures are counted.
 * Open: calls skip this provider at once, without waiting for a timeout,
 *   and go to the next candidate. A provider that is down gets a rest
 *   instead of a flood of requests that will fail anyway.
 * Half-open: after the cool-down, one trial call is let through. Success
 *   closes the breaker; failure opens it for another cool-down.
 */
export type BreakerState = 'closed' | 'open' | 'half_open';

export interface BreakerOptions {
  /** Consecutive failures that open the breaker. */
  failureThreshold: number;
  /** How long it stays open before a trial call. */
  openMs: number;
}

export class CircuitBreaker {
  private current: BreakerState = 'closed';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private trialInFlight = false;

  constructor(
    private readonly options: BreakerOptions,
    private readonly now: () => number = Date.now,
  ) {}

  /** The state right now, moving from open to half-open when the cool-down is over. */
  get state(): BreakerState {
    if (
      this.current === 'open' &&
      this.now() - this.openedAt >= this.options.openMs
    ) {
      this.current = 'half_open';
      this.trialInFlight = false;
    }
    return this.current;
  }

  /** Milliseconds until an open breaker lets a trial through. */
  get retryInMs(): number {
    return this.state === 'open'
      ? this.options.openMs - (this.now() - this.openedAt)
      : 0;
  }

  /**
   * May a call go to this provider now? In half-open, only one: the trial.
   * Everyone else keeps skipping it until the trial has answered.
   */
  tryAcquire(): boolean {
    switch (this.state) {
      case 'closed':
        return true;
      case 'open':
        return false;
      case 'half_open':
        if (this.trialInFlight) return false;
        this.trialInFlight = true;
        return true;
    }
  }

  onSuccess(): void {
    this.consecutiveFailures = 0;
    this.trialInFlight = false;
    this.current = 'closed';
  }

  onFailure(): void {
    this.trialInFlight = false;
    if (this.current === 'half_open') {
      this.open();
      return;
    }
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.options.failureThreshold) this.open();
  }

  private open(): void {
    this.current = 'open';
    this.openedAt = this.now();
    this.consecutiveFailures = 0;
  }
}
