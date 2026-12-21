import type { NewUsageEvent } from '../db/schema.js';
import type { Priced } from '../pricing/pricing.service.js';
import { type Usage, ZERO_USAGE } from '../providers/provider.js';
import type { Task } from '../config/gateway-config.js';
import type { Tags } from '../tags/tags.js';

export type CallStatus = NewUsageEvent['status'];
export type PriceFn = (model: string, usage: Usage) => Priced | undefined;

/**
 * Collects what happened to one request while it runs, then becomes one
 * ledger row. Every exit path (success, refusal, provider error, cut stream,
 * client hang-up) ends in exactly one `finish()`.
 */
export class CallRecord {
  private readonly startedAt = performance.now();
  provider: string | null = null;
  model: string | null = null;
  private finished = false;
  /** Set when a budget cap sent this call to a cheaper model. */
  downgraded = false;
  /** The task routing used, for `auto` calls. */
  task: Task | null = null;
  /** Provider calls made, retries included. */
  attempts = 0;
  /** True when a model after the primary answered. */
  fallback = false;
  /** Distinct personal values masked before the call left. */
  maskedEntities = 0;

  constructor(
    readonly requestId: string,
    readonly tenantId: string,
    readonly tags: Tags,
    readonly requestedModel: string,
    readonly streamed: boolean,
    private readonly price: PriceFn,
  ) {}

  servedBy(provider: string, model: string): void {
    this.provider = provider;
    this.model = model;
  }

  /** The ledger row, or undefined if this record was already finished. */
  finish(outcome: {
    status: CallStatus;
    httpStatus: number;
    errorCode?: string | null;
    usage?: Usage;
    tokensEstimated?: boolean;
  }): NewUsageEvent | undefined {
    if (this.finished) return undefined;
    this.finished = true;
    const usage = outcome.usage ?? ZERO_USAGE;
    // A call that reached a provider is priced, even at zero tokens, so the
    // report can tell "cost nothing" from "never priced".
    const priced = this.model ? this.price(this.model, usage) : undefined;
    return {
      requestId: this.requestId,
      tenantId: this.tenantId,
      team: this.tags.team,
      feature: this.tags.feature,
      customer: this.tags.customer,
      requestedModel: this.requestedModel,
      provider: this.provider,
      model: this.model,
      status: outcome.status,
      httpStatus: outcome.httpStatus,
      errorCode: outcome.errorCode ?? null,
      streamed: this.streamed,
      latencyMs: Math.round(performance.now() - this.startedAt),
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      outputTokens: usage.outputTokens,
      tokensEstimated: outcome.tokensEstimated ?? false,
      costNanos: priced?.costNanos ?? null,
      priceVersion: priced?.priceVersion ?? null,
      downgraded: this.downgraded,
      task: this.task,
      attempts: this.attempts,
      fallback: this.fallback,
      maskedEntities: this.maskedEntities,
    };
  }
}
