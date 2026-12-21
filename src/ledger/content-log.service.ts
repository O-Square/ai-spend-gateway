import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { and, eq, lt, sql } from 'drizzle-orm';
import { InjectGatewayConfig } from '../config/config.module.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { InjectDatabase } from '../db/database.module.js';
import type { Database } from '../db/database.js';
import { callContents } from '../db/schema.js';
import type { ChatMessage } from '../openai/chat-schema.js';

const PURGE_EVERY_MS = 60 * 60 * 1000;

/**
 * Stores prompt and answer text, only for tenants that opted in, only the
 * masked text, and only for their retention period. Off by default: the
 * gateway's own records are about cost and usage, not content.
 */
@Injectable()
export class ContentLogService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger('ContentLog');
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDatabase() private readonly db: Database,
    @InjectGatewayConfig() private readonly config: GatewayConfig,
  ) {}

  enabledFor(tenantId: string): boolean {
    return this.config.tenants[tenantId]?.contentLogging.enabled === true;
  }

  async record(entry: {
    tenantId: string;
    requestId: string;
    messages: ChatMessage[];
    answer: string | null;
  }): Promise<void> {
    if (!this.enabledFor(entry.tenantId)) return;
    try {
      await this.db.insert(callContents).values(entry);
    } catch (error) {
      this.logger.error(`Failed to store content: ${(error as Error).message}`);
    }
  }

  /** Deletes every tenant's content older than its retention period. */
  async purge(now = new Date()): Promise<number> {
    let deleted = 0;
    for (const [tenantId, tenant] of Object.entries(this.config.tenants)) {
      // Tenants that turned logging off get their old rows purged too, with
      // the retention they last had.
      const cutoff = new Date(
        now.getTime() - tenant.contentLogging.retentionDays * 86_400_000,
      );
      const rows = await this.db
        .delete(callContents)
        .where(
          and(
            eq(callContents.tenantId, tenantId),
            lt(callContents.createdAt, cutoff),
          ),
        )
        .returning({ id: callContents.id });
      deleted += rows.length;
    }
    // Rows of tenants no longer in the config: nobody is entitled to them.
    const known = Object.keys(this.config.tenants);
    const orphans = await this.db
      .delete(callContents)
      .where(
        known.length > 0
          ? sql`${callContents.tenantId} not in (${sql.join(
              known.map((id) => sql`${id}`),
              sql`, `,
            )})`
          : sql`true`,
      )
      .returning({ id: callContents.id });
    return deleted + orphans.length;
  }

  onModuleInit(): void {
    const run = () =>
      this.purge().catch((error: unknown) =>
        this.logger.error(`Purge failed: ${(error as Error).message}`),
      );
    void run();
    this.timer = setInterval(() => void run(), PURGE_EVERY_MS).unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }
}
