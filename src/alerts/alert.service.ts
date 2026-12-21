import { Injectable, Logger } from '@nestjs/common';
import { InjectEnv } from '../config/config.module.js';
import type { Env } from '../config/env.js';

export interface BudgetAlert {
  kind: 'alert' | 'cap';
  tenantId: string;
  scope: string;
  period: string;
  owner?: string;
  spentUsd: string;
  budgetUsd: string;
  usedPercent: number;
  onCap: 'downgrade' | 'reject';
}

/**
 * Tells a budget's owner that spend crossed a line. Always a log line;
 * also a POST to ALERT_WEBHOOK_URL when set (the `text` field works for
 * Slack and Teams incoming webhooks). A failed webhook never fails a call.
 */
@Injectable()
export class AlertService {
  private readonly logger = new Logger('Alerts');

  constructor(@InjectEnv() private readonly env: Env) {}

  async send(alert: BudgetAlert): Promise<void> {
    const text = alertText(alert);
    this.logger.warn({ msg: text, ...alert });
    if (!this.env.ALERT_WEBHOOK_URL) return;
    try {
      await fetch(this.env.ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, alert }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      this.logger.error(`Alert webhook failed: ${(error as Error).message}`);
    }
  }
}

export function alertText(a: BudgetAlert): string {
  const who = a.owner ? ` (owner: ${a.owner})` : '';
  if (a.kind === 'alert') {
    return `AI budget for ${a.scope}${who} is at ${a.usedPercent}%: $${a.spentUsd} of $${a.budgetUsd} in ${a.period}.`;
  }
  const then =
    a.onCap === 'downgrade'
      ? 'Calls now fall back to cheaper models.'
      : 'Calls are refused until the budget is raised.';
  return `AI budget for ${a.scope}${who} reached its cap: $${a.spentUsd} of $${a.budgetUsd} in ${a.period}. ${then}`;
}
