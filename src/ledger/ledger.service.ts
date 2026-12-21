import { Injectable, Logger } from '@nestjs/common';
import { InjectDatabase } from '../db/database.module.js';
import type { Database } from '../db/database.js';
import { type NewUsageEvent, usageEvents } from '../db/schema.js';

/**
 * Writes usage events. The write happens after the answer has gone out: by
 * then the tokens are spent, and failing the request would not unspend them.
 * A failed write is logged loudly instead, with the numbers, so it can be
 * replayed by hand.
 */
@Injectable()
export class LedgerService {
  private readonly logger = new Logger('Ledger');

  constructor(@InjectDatabase() private readonly db: Database) {}

  async record(event: NewUsageEvent): Promise<void> {
    try {
      await this.db.insert(usageEvents).values(event);
    } catch (error) {
      this.logger.error({
        msg: 'Failed to write usage event',
        error: rootMessage(error),
        event,
      });
    }
  }
}

/** Drizzle wraps the driver's error; the useful message is in `cause`. */
function rootMessage(error: unknown): string {
  let current = error as { message?: string; cause?: unknown } | undefined;
  while (current?.cause) current = current.cause as typeof current;
  return current?.message ?? String(error);
}
