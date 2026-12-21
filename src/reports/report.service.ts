import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, lt, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { scopeOf } from '../budgets/budget.service.js';
import { InjectGatewayConfig } from '../config/config.module.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { InjectDatabase } from '../db/database.module.js';
import type { Database } from '../db/database.js';
import { usageEvents } from '../db/schema.js';
import { costNanos, formatUsd, NANOS_PER_USD } from '../pricing/cost.js';
import type { PriceTable } from '../pricing/prices.js';
import { priceOf, PRICE_TABLE } from '../pricing/pricing.service.js';

/**
 * The monthly report: the ledger turned into the answers finance asks for.
 * Every number comes from usage_events, never from the budget counters, so
 * the report is right even if a counter drifted.
 */
export interface MonthlyReport {
  tenantId: string;
  month: string;
  currency: 'USD';
  /** Price table versions found on this month's calls. */
  priceVersions: string[];
  totals: {
    calls: number;
    okCalls: number;
    failedCalls: number;
    refusedCalls: number;
    budgetRefusals: number;
    downgradedCalls: number;
    fallbackCalls: number;
    maskedCalls: number;
    estimatedTokenCalls: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    costUsd: string;
  };
  spendByTeam: Array<{
    team: string;
    calls: number;
    costUsd: string;
    budgetUsd: string | null;
    usedPercent: number | null;
  }>;
  /** Cost per task: what one call of each feature costs on average. */
  costByFeature: Array<{
    feature: string;
    calls: number;
    costUsd: string;
    costPerCallUsd: string;
  }>;
  costByTaskType: Array<{
    task: string;
    calls: number;
    costUsd: string;
    costPerCallUsd: string;
  }>;
  topModels: Array<{
    provider: string;
    model: string;
    calls: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    costUsd: string;
    sharePercent: number;
  }>;
  budgets: Array<{
    scope: string;
    owner: string | null;
    budgetUsd: string;
    spentUsd: string;
    usedPercent: number;
    state: 'ok' | 'alert' | 'capped' | 'hard_capped';
  }>;
  /**
   * The month recomputed from token counts with the current price table.
   * A difference means prices changed since the calls were made (or a
   * model has no price now).
   */
  recomputed: {
    priceVersion: string;
    costUsd: string;
    differenceUsd: string;
    unpricedModels: string[];
  };
}

const num = (column: SQL | AnyPgColumn) =>
  sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
const count = (filter?: SQL) =>
  (filter
    ? sql<number>`count(*) filter (where ${filter})`
    : sql<number>`count(*)`
  ).mapWith(Number);

/** '2026-12' to the first instant of that month and of the next, in UTC. */
export function monthRange(month: string): { from: Date; to: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error(`Invalid month '${month}': use YYYY-MM`);
  }
  const [year, m] = month.split('-').map(Number) as [number, number];
  return {
    from: new Date(Date.UTC(year, m - 1, 1)),
    to: new Date(Date.UTC(year, m, 1)),
  };
}

@Injectable()
export class ReportService {
  constructor(
    @InjectDatabase() private readonly db: Database,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
    @Inject(PRICE_TABLE) private readonly prices: PriceTable,
  ) {}

  async monthly(tenantId: string, month: string): Promise<MonthlyReport> {
    const { from, to } = monthRange(month);
    const inMonth = and(
      eq(usageEvents.tenantId, tenantId),
      gte(usageEvents.createdAt, from),
      lt(usageEvents.createdAt, to),
    );
    const e = usageEvents;

    const [totals] = await this.db
      .select({
        calls: count(),
        okCalls: count(sql`${e.status} = 'ok'`),
        failedCalls: count(sql`${e.status} in ('error', 'stream_cut')`),
        refusedCalls: count(sql`${e.status} = 'rejected'`),
        budgetRefusals: count(sql`${e.errorCode} = 'budget_exceeded'`),
        downgradedCalls: count(sql`${e.downgraded}`),
        fallbackCalls: count(sql`${e.fallback}`),
        maskedCalls: count(sql`${e.maskedEntities} > 0`),
        estimatedTokenCalls: count(sql`${e.tokensEstimated}`),
        inputTokens: num(e.inputTokens),
        cachedInputTokens: num(e.cachedInputTokens),
        outputTokens: num(e.outputTokens),
        costNanos: num(e.costNanos),
      })
      .from(e)
      .where(inMonth);

    const byTeam = await this.db
      .select({ team: e.team, calls: count(), costNanos: num(e.costNanos) })
      .from(e)
      .where(inMonth)
      .groupBy(e.team)
      .orderBy(sql`3 desc`);

    // Cost per task counts successful calls only: a refused call has no
    // cost and would make every feature look cheaper than it is.
    const okInMonth = and(inMonth, eq(e.status, 'ok'));
    const byFeature = await this.db
      .select({
        feature: e.feature,
        calls: count(),
        costNanos: num(e.costNanos),
      })
      .from(e)
      .where(okInMonth)
      .groupBy(e.feature)
      .orderBy(sql`3 desc`);

    const byTask = await this.db
      .select({ task: e.task, calls: count(), costNanos: num(e.costNanos) })
      .from(e)
      .where(and(okInMonth, sql`${e.task} is not null`))
      .groupBy(e.task)
      .orderBy(sql`3 desc`);

    const byModel = await this.db
      .select({
        provider: e.provider,
        model: e.model,
        calls: count(),
        inputTokens: num(e.inputTokens),
        cachedInputTokens: num(e.cachedInputTokens),
        cacheWriteTokens: num(e.cacheWriteTokens),
        outputTokens: num(e.outputTokens),
        costNanos: num(e.costNanos),
      })
      .from(e)
      .where(and(inMonth, sql`${e.model} is not null`))
      .groupBy(e.provider, e.model)
      .orderBy(sql`8 desc`);

    const versions = await this.db
      .selectDistinct({ version: e.priceVersion })
      .from(e)
      .where(and(inMonth, sql`${e.priceVersion} is not null`));

    const t = totals!;
    const totalNanos = t.costNanos;
    const share = (nanos: number) =>
      totalNanos === 0 ? 0 : Math.round((nanos / totalNanos) * 1000) / 10;
    const perCall = (nanos: number, calls: number) =>
      formatUsd(calls === 0 ? 0 : Math.round(nanos / calls), 6);

    // Budgets, from the ledger: spend per team or feature this month.
    const tenant = this.config.tenants[tenantId];
    const spentByScope = new Map<string, number>([
      ...byTeam.map((r) => [`team:${r.team}`, r.costNanos] as const),
      ...(
        await this.db
          .select({ feature: e.feature, costNanos: num(e.costNanos) })
          .from(e)
          .where(inMonth)
          .groupBy(e.feature)
      ).map((r) => [`feature:${r.feature}`, r.costNanos] as const),
    ]);
    const budgets = (tenant?.budgets ?? []).map((budget) => {
      const scope = scopeOf(budget);
      const limit = Math.round(budget.monthlyUsd * NANOS_PER_USD);
      const spent = spentByScope.get(scope) ?? 0;
      const used = spent / limit;
      return {
        scope,
        owner: budget.owner ?? null,
        budgetUsd: formatUsd(limit, 2),
        spentUsd: formatUsd(spent, 2),
        usedPercent: Math.round(used * 1000) / 10,
        state:
          used >= budget.hardCapAt
            ? ('hard_capped' as const)
            : used >= 1
              ? ('capped' as const)
              : used >= budget.alertAt
                ? ('alert' as const)
                : ('ok' as const),
      };
    });
    const teamBudget = (team: string) =>
      budgets.find((b) => b.scope === `team:${team}`);

    // Recompute from tokens with today's prices.
    let recomputedNanos = 0;
    const unpriced: string[] = [];
    for (const row of byModel) {
      const price = row.model
        ? priceOf(this.prices, this.config, row.model)
        : undefined;
      if (!price) {
        unpriced.push(row.model ?? 'unknown');
        continue;
      }
      recomputedNanos += costNanos(row, price);
    }

    return {
      tenantId,
      month,
      currency: 'USD',
      priceVersions: versions.map((v) => v.version!).sort(),
      totals: {
        calls: t.calls,
        okCalls: t.okCalls,
        failedCalls: t.failedCalls,
        refusedCalls: t.refusedCalls,
        budgetRefusals: t.budgetRefusals,
        downgradedCalls: t.downgradedCalls,
        fallbackCalls: t.fallbackCalls,
        maskedCalls: t.maskedCalls,
        estimatedTokenCalls: t.estimatedTokenCalls,
        inputTokens: t.inputTokens,
        cachedInputTokens: t.cachedInputTokens,
        outputTokens: t.outputTokens,
        costUsd: formatUsd(totalNanos),
      },
      spendByTeam: byTeam.map((r) => {
        const budget = teamBudget(r.team);
        return {
          team: r.team,
          calls: r.calls,
          costUsd: formatUsd(r.costNanos),
          budgetUsd: budget?.budgetUsd ?? null,
          usedPercent: budget?.usedPercent ?? null,
        };
      }),
      costByFeature: byFeature.map((r) => ({
        feature: r.feature,
        calls: r.calls,
        costUsd: formatUsd(r.costNanos),
        costPerCallUsd: perCall(r.costNanos, r.calls),
      })),
      costByTaskType: byTask.map((r) => ({
        task: r.task!,
        calls: r.calls,
        costUsd: formatUsd(r.costNanos),
        costPerCallUsd: perCall(r.costNanos, r.calls),
      })),
      topModels: byModel.map((r) => ({
        provider: r.provider ?? 'unknown',
        model: r.model!,
        calls: r.calls,
        inputTokens: r.inputTokens,
        cachedInputTokens: r.cachedInputTokens,
        outputTokens: r.outputTokens,
        costUsd: formatUsd(r.costNanos),
        sharePercent: share(r.costNanos),
      })),
      budgets,
      recomputed: {
        priceVersion: this.prices.version,
        costUsd: formatUsd(recomputedNanos),
        differenceUsd: formatUsd(recomputedNanos - totalNanos),
        unpricedModels: unpriced,
      },
    };
  }
}
