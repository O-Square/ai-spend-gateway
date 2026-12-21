import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectGatewayConfig } from '../config/config.module.js';
import type {
  GatewayConfig,
  ResilienceConfig,
} from '../config/gateway-config.js';
import { type BreakerState, CircuitBreaker } from './circuit-breaker.js';
import { RetryBudget } from './retry-budget.js';

/** Time and randomness, injectable so tests don't wait or guess. */
export interface ResilienceClock {
  now(): number;
  random(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const RESILIENCE_CLOCK = Symbol('RESILIENCE_CLOCK');

export const realClock: ResilienceClock = {
  now: () => Date.now(),
  random: () => Math.random(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const timer = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    }),
};

/**
 * One circuit breaker and one retry budget per provider, shared by every
 * request this process handles. They live in memory: each gateway replica
 * learns about a failing provider on its own, which takes a few failed calls
 * per replica and needs no shared state.
 */
@Injectable()
export class ResilienceService {
  readonly settings: ResilienceConfig;
  readonly clock: ResilienceClock;
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly budgets = new Map<string, RetryBudget>();

  constructor(
    @InjectGatewayConfig() config: GatewayConfig,
    @Optional() @Inject(RESILIENCE_CLOCK) clock?: ResilienceClock,
  ) {
    this.settings = config.resilience;
    this.clock = clock ?? realClock;
  }

  breaker(provider: string): CircuitBreaker {
    let breaker = this.breakers.get(provider);
    if (!breaker) {
      breaker = new CircuitBreaker(this.settings.breaker, () =>
        this.clock.now(),
      );
      this.breakers.set(provider, breaker);
    }
    return breaker;
  }

  retryBudget(provider: string): RetryBudget {
    let budget = this.budgets.get(provider);
    if (!budget) {
      budget = new RetryBudget(this.settings.retryBudget);
      this.budgets.set(provider, budget);
    }
    return budget;
  }

  /** Breaker states, for the readiness check and dashboards. */
  states(): Record<string, BreakerState> {
    return Object.fromEntries(
      [...this.breakers].map(([name, breaker]) => [name, breaker.state]),
    );
  }
}
