import { type DynamicModule, Logger, Module } from '@nestjs/common';
import { ENV, GATEWAY_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { GatewayConfig } from '../config/gateway-config.js';
import { buildProviders } from './build-providers.js';
import { ProviderRegistry } from './provider-registry.js';

@Module({})
export class ProvidersModule {
  /**
   * The providers this gateway can reach. Tests pass their own registry,
   * full of fake providers they control.
   */
  static forRoot(registry?: ProviderRegistry): DynamicModule {
    return {
      module: ProvidersModule,
      global: true,
      providers: [
        {
          provide: ProviderRegistry,
          inject: [ENV, GATEWAY_CONFIG],
          useFactory: (env: Env, config: GatewayConfig) => {
            const built = registry ?? new ProviderRegistry(buildProviders(env));
            warnAboutUnreachableModels(config, built);
            return built;
          },
        },
      ],
      exports: [ProviderRegistry],
    };
  }
}

/**
 * A model whose provider has no key is not an error at boot (you may run
 * without Anthropic today), but it should never be a surprise either.
 */
function warnAboutUnreachableModels(
  config: GatewayConfig,
  registry: ProviderRegistry,
) {
  const logger = new Logger('Providers');
  logger.log(`Providers available: ${registry.names().join(', ')}`);
  for (const [model, { provider }] of Object.entries(config.models)) {
    if (!registry.has(provider)) {
      logger.warn(
        `Model '${model}' needs provider '${provider}', which has no key: it will answer 503`,
      );
    }
  }
}
