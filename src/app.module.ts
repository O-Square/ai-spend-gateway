import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth/auth.guard.js';
import { OpenAIErrorFilter } from './common/openai-error.filter.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import type { GatewayConfig } from './config/gateway-config.js';
import { GatewayModule } from './gateway/gateway.module.js';
import { HealthController } from './health/health.controller.js';
import type { ProviderRegistry } from './providers/provider-registry.js';
import { ProvidersModule } from './providers/providers.module.js';

export interface AppOptions {
  env: Env;
  config: GatewayConfig;
  /** Tests pass their own registry of fake providers. */
  providers?: ProviderRegistry;
}

@Module({})
export class AppModule {
  static forRoot({ env, config, providers }: AppOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(env, config),
        ProvidersModule.forRoot(providers),
        GatewayModule,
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
