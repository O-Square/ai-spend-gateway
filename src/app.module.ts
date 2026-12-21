import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth/auth.guard.js';
import { BudgetsModule } from './budgets/budgets.module.js';
import { OpenAIErrorFilter } from './common/openai-error.filter.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import type { GatewayConfig } from './config/gateway-config.js';
import { DatabaseModule } from './db/database.module.js';
import type { Database } from './db/database.js';
import { GatewayModule } from './gateway/gateway.module.js';
import { HealthController } from './health/health.controller.js';
import { LedgerModule } from './ledger/ledger.module.js';
import type { PriceTable } from './pricing/prices.js';
import { PricingModule } from './pricing/pricing.module.js';
import type { ProviderRegistry } from './providers/provider-registry.js';
import { ProvidersModule } from './providers/providers.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ResilienceModule } from './resilience/resilience.module.js';

export interface AppOptions {
  env: Env;
  config: GatewayConfig;
  prices: PriceTable;
  /** Tests pass their own registry of fake providers. */
  providers?: ProviderRegistry;
  /** Tests pass an in-process database (PGlite). */
  db?: Database;
}

@Module({})
export class AppModule {
  static forRoot({
    env,
    config,
    prices,
    providers,
    db,
  }: AppOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(env, config),
        DatabaseModule.forRoot(db),
        ProvidersModule.forRoot(providers),
        PricingModule.forRoot(prices),
        LedgerModule,
        BudgetsModule,
        ResilienceModule,
        GatewayModule,
        ReportsModule,
      ],
      controllers: [HealthController],
      providers: [
        // Every route needs a gateway key unless marked @Public().
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: OpenAIErrorFilter },
      ],
    };
  }
}
