import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Public } from '../auth/public.decorator.js';
import { InjectDatabase } from '../db/database.module.js';
import type { Database } from '../db/database.js';
import { ResilienceService } from '../resilience/resilience.service.js';

const READINESS_TIMEOUT_MS = 2_000;

@Public()
@Controller('health')
export class HealthController {
  constructor(
    @InjectDatabase() private readonly db: Database,
    private readonly resilience: ResilienceService,
  ) {}

  /**
   * Liveness only: is the process up? It checks no dependency, so a database
   * or provider blip never makes the orchestrator restart healthy gateways.
   */
  @Get()
  live() {
    return { status: 'ok' };
  }

  /**
   * Readiness: should this instance get traffic? Without the database the
   * gateway can't record usage or check budgets, so it says no. Providers are
   * not checked: one provider down is what fallback is for.
   */
  @Get('ready')
  async ready() {
    try {
      await Promise.race([
        this.db.execute(sql`select 1`),
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('timeout')),
            READINESS_TIMEOUT_MS,
          ).unref(),
        ),
      ]);
      return {
        status: 'ok',
        checks: { database: 'up' },
        // Information, not a check: an open breaker means fallback is doing
        // its job, not that this instance should leave the load balancer.
        circuitBreakers: this.resilience.states(),
      };
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        checks: { database: 'down' },
      });
    }
  }
}
