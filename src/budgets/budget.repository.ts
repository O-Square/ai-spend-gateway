import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { InjectDatabase } from '../db/database.module.js';
import type { Database } from '../db/database.js';
import { budgetCounters } from '../db/schema.js';

export interface CounterKey {
  tenantId: string;
  scope: string;
  period: string;
}

export interface Counter {
  spentNanos: number;
  reservedNanos: number;
}

const returned = {
  spentNanos: budgetCounters.spentNanos,
  reservedNanos: budgetCounters.reservedNanos,
};

/**
 * The budget counters, each change a single SQL statement.
 *
 * That is the whole concurrency story: "read the counter, decide, write it
 * back" from two gateway replicas at once loses updates. One
 * `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` adds this call's estimate
 * and hands back the total including every other call's, atomically. The
 * decision is then made on numbers no one else can have missed.
 */
@Injectable()
export class BudgetRepository {
  constructor(@InjectDatabase() private readonly db: Database) {}

  /** Adds an estimate to `reserved` and returns the counter after the add. */
  async reserve(key: CounterKey, nanos: number): Promise<Counter> {
    const [row] = await this.db
      .insert(budgetCounters)
      .values({ ...key, reservedNanos: nanos })
      .onConflictDoUpdate({
        target: [
          budgetCounters.tenantId,
          budgetCounters.scope,
          budgetCounters.period,
        ],
        set: { reservedNanos: sql`${budgetCounters.reservedNanos} + ${nanos}` },
      })
      .returning(returned);
    return row!;
  }

  /**
   * Swaps a reservation for the real cost (0 for a refused call) and returns
   * the counter after.
   */
  async settle(
    key: CounterKey,
    reservedNanos: number,
    actualNanos: number,
  ): Promise<Counter> {
    const [row] = await this.db
      .update(budgetCounters)
      .set({
        spentNanos: sql`${budgetCounters.spentNanos} + ${actualNanos}`,
        reservedNanos: sql`greatest(${budgetCounters.reservedNanos} - ${reservedNanos}, 0)`,
      })
      .where(this.match(key))
      .returning(returned);
    return row ?? { spentNanos: 0, reservedNanos: 0 };
  }

  /**
   * Marks an alert as sent, once: true only for the one caller that set it.
   * Two replicas crossing 80% at the same moment send one alert, not two.
   */
  async claimAlert(key: CounterKey, kind: 'alert' | 'cap'): Promise<boolean> {
    const column =
      kind === 'alert' ? budgetCounters.alertedAt : budgetCounters.cappedAt;
    const rows = await this.db
      .update(budgetCounters)
      .set(
        kind === 'alert' ? { alertedAt: sql`now()` } : { cappedAt: sql`now()` },
      )
      .where(and(this.match(key), sql`${column} is null`))
      .returning({ scope: budgetCounters.scope });
    return rows.length === 1;
  }

  async read(
    tenantId: string,
    period: string,
  ): Promise<Array<Counter & { scope: string }>> {
    return this.db
      .select({ scope: budgetCounters.scope, ...returned })
      .from(budgetCounters)
      .where(
        and(
          eq(budgetCounters.tenantId, tenantId),
          eq(budgetCounters.period, period),
        ),
      );
  }

  private match(key: CounterKey) {
    return and(
      eq(budgetCounters.tenantId, key.tenantId),
      eq(budgetCounters.scope, key.scope),
      eq(budgetCounters.period, key.period),
    );
  }
}
