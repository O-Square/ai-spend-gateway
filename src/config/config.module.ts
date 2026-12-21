import { DynamicModule, Global, Inject, Module } from '@nestjs/common';
import type { Env } from './env.js';
import type { GatewayConfig } from './gateway-config.js';

export const ENV = Symbol('ENV');
export const GATEWAY_CONFIG = Symbol('GATEWAY_CONFIG');

/** `constructor(@InjectEnv() env: Env)` */
export const InjectEnv = () => Inject(ENV);
/** `constructor(@InjectGatewayConfig() config: GatewayConfig)` */
export const InjectGatewayConfig = () => Inject(GATEWAY_CONFIG);

/**
 * Holds the env and policy file that main.ts already validated. Taking parsed
 * objects lets tests build the app with any config, without files or globals.
 */
@Global()
@Module({})
export class ConfigModule {
  static forRoot(env: Env, config: GatewayConfig): DynamicModule {
    return {
      module: ConfigModule,
      providers: [
        { provide: ENV, useValue: Object.freeze({ ...env }) },
        { provide: GATEWAY_CONFIG, useValue: structuredClone(config) },
      ],
      exports: [ENV, GATEWAY_CONFIG],
    };
  }
}
