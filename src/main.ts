import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { InvalidEnvError, parseEnv } from './config/env.js';
import {
  InvalidGatewayConfigError,
  loadGatewayConfig,
} from './config/gateway-config.js';

function loadOrExit() {
  try {
    const env = parseEnv(process.env);
    return { env, config: loadGatewayConfig(env.GATEWAY_CONFIG) };
  } catch (error) {
    if (
      error instanceof InvalidEnvError ||
      error instanceof InvalidGatewayConfigError
    ) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const { env, config } = loadOrExit();
const logger = new ConsoleLogger({
  json: env.NODE_ENV === 'production',
  logLevels: logLevelsFrom(env.LOG_LEVEL),
});
// bodyParser off here: configureApp sets it with our size limit.
const app = await NestFactory.create<NestExpressApplication>(
  AppModule.forRoot({ env, config }),
  {
    logger,
    bodyParser: false,
  },
);
configureApp(app, env);
await app.listen(env.PORT);

function logLevelsFrom(level: typeof env.LOG_LEVEL) {
  const order = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;
  return order.slice(0, order.indexOf(level) + 1);
}
