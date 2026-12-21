import { Inject, Injectable, Logger } from '@nestjs/common';
import { AlertService } from '../alerts/alert.service.js';
import { InjectGatewayConfig } from '../config/config.module.js';
import type { BudgetConfig, GatewayConfig } from '../config/gateway-config.js';
import { formatUsd, NANOS_PER_USD } from '../pricing/cost.js';
import { PricingService } from '../pricing/pricing.service.js';
import type { Tags } from '../tags/tags.js';
import { BudgetRepository, type CounterKey } from './budget.repository.js';
import { type BudgetAction, decideBudget, strictest } from './decide.js';

/** What a call holds on its budgets between the check and the settlement. */
export interface Reservation {
  holds: Array<{ key: CounterKey; budget: BudgetConfig }>;
  estimateNanos: number;
}

export interface BudgetCheck {
  action: BudgetAction;
  /** The model to call: the requested one, or the cheaper one at the cap. */
  model: string;
  reservation: Reservation;
  /** For a refusal: which budget said no. */
  blockedBy?: string;
}

export interface BudgetStatus {
  scope: string;
  owner?: string;
  period: string;
  budgetUsd: string;
  spentUsd: string;
  inFlightUsd: string;
  usedPercent: number;
  state: 'ok' | 'alert' | 'capped' | 'hard_capped';
  onCap: 'downgrade' | 'reject';
}

/** The calendar month a moment falls in, in UTC: '2026-12'. */
export function periodOf(date: Date): string {
  return date.toISOString().slice(0, 7);
}

export function scopeOf(budget: BudgetConfig): string {
  return 'team' in budget.scope
    ? `team:${budget.scope.team}`
    : `feature:${budget.scope.feature}`;
}

/**
 * Budgets per team or feature: checked before a call on its worst-case
 * cost, settled after it on the real one.
 */
@Injectable()
export class BudgetService {
  private readonly logger = new Logger('Budgets');

  constructor(
    @InjectGatewayConfig() private readonly config: GatewayConfig,
    @Inject(BudgetRepository) private readonly counters: BudgetRepository,
    @Inject(PricingService) private readonly pricing: PricingService,
    @Inject(AlertService) private readonly alerts: AlertService,
  ) {}

  /**
   * Reserves this call's worst case on every budget it falls under and
   * decides what happens to it. A refused call has already given its
   * reservation back.
   */
  async check(input: {
    tenantId: string;
    tags: Tags;
    model: string;
    inputTokens: number;
    maxOutputTokens: number;
    now?: Date;
  }): Promise<BudgetCheck> {
    const budgets = this.budgetsFor(input.tenantId, input.tags);
    const none: Reservation = { holds: [], estimateNanos: 0 };
    if (budgets.length === 0) {
      return { action: 'allow', model: input.model, reservation: none };
    }

    // Worst case: every output token the request may produce.
    const estimateNanos =
      this.pricing.cost(input.model, {
        inputTokens: input.inputTokens,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: input.maxOutputTokens,
      })?.costNanos ?? 0;

    const period = periodOf(input.now ?? new Date());
    const reservation: Reservation = { holds: [], estimateNanos };
    const decisions: Array<{ action: BudgetAction; scope: string }> = [];
    for (const budget of budgets) {
      const key = { tenantId: input.tenantId, scope: scopeOf(budget), period };
      const counter = await this.counters.reserve(key, estimateNanos);
      reservation.holds.push({ key, budget });
      const { action } = decideBudget(
        { limitNanos: limitNanos(budget), ...counter },
        budget,
      );
      decisions.push({ action, scope: key.scope });
    }

    const action = strictest(decisions.map((d) => d.action));
    if (action === 'reject') {
      await this.settle(reservation, 0);
      return {
        action,
        model: input.model,
        reservation: none,
        blockedBy: decisions.find((d) => d.action === 'reject')?.scope,
      };
    }
    const model =
      action === 'downgrade'
        ? (this.config.models[input.model]?.downgradeTo ?? input.model)
        : input.model;
    return { action, model, reservation };
  }

  /**
   * Swaps the reservation for the real cost, then tells the owner if this
   * call pushed spend past the alert line or the cap. Never throws: the call
   * already happened.
   */
  async settle(reservation: Reservation, actualNanos: number): Promise<void> {
    for (const { key, budget } of reservation.holds) {
      try {
        const after = await this.counters.settle(
          key,
          reservation.estimateNanos,
          actualNanos,
        );
        await this.maybeAlert(key, budget, after.spentNanos);
      } catch (error) {
        this.logger.error(
          `Failed to settle ${key.scope}: ${(error as Error).message}`,
        );
      }
    }
  }

  async status(tenantId: string, now = new Date()): Promise<BudgetStatus[]> {
    const period = periodOf(now);
    const tenant = this.config.tenants[tenantId];
    if (!tenant) return [];
    const counters = new Map(
      (await this.counters.read(tenantId, period)).map((c) => [c.scope, c]),
    );
    return tenant.budgets.map((budget) => {
      const scope = scopeOf(budget);
      const counter = counters.get(scope);
      const spent = counter?.spentNanos ?? 0;
      const limit = limitNanos(budget);
      const share = spent / limit;
      return {
        scope,
        ...(budget.owner ? { owner: budget.owner } : {}),
        period,
        budgetUsd: formatUsd(limit, 2),
        spentUsd: formatUsd(spent, 2),
        inFlightUsd: formatUsd(counter?.reservedNanos ?? 0, 2),
        usedPercent: Math.round(share * 1000) / 10,
        state:
          share >= budget.hardCapAt
            ? 'hard_capped'
            : share >= 1
              ? 'capped'
              : share >= budget.alertAt
                ? 'alert'
                : 'ok',
        onCap: budget.onCap,
      };
    });
  }

  private budgetsFor(tenantId: string, tags: Tags): BudgetConfig[] {
    return (this.config.tenants[tenantId]?.budgets ?? []).filter((b) =>
      'team' in b.scope
        ? b.scope.team === tags.team
        : b.scope.feature === tags.feature,
    );
  }

  private async maybeAlert(
    key: CounterKey,
    budget: BudgetConfig,
    spentNanos: number,
  ): Promise<void> {
    const share = spentNanos / limitNanos(budget);
    // claimAlert is true for exactly one caller per month and kind.
    for (const kind of ['alert', 'cap'] as const) {
      const line = kind === 'alert' ? budget.alertAt : 1;
      if (share < line || !(await this.counters.claimAlert(key, kind)))
        continue;
      await this.alerts.send({
        kind,
        tenantId: key.tenantId,
        scope: key.scope,
        period: key.period,
        ...(budget.owner ? { owner: budget.owner } : {}),
        spentUsd: formatUsd(spentNanos, 2),
        budgetUsd: formatUsd(limitNanos(budget), 2),
        usedPercent: Math.round(share * 100),
        onCap: budget.onCap,
      });
    }
  }
}

function limitNanos(budget: BudgetConfig): number {
  return Math.round(budget.monthlyUsd * NANOS_PER_USD);
}
