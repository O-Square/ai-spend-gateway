import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { type Env, InvalidEnvError, parseEnv } from './config/env.js';
import { InvalidGatewayConfigError } from './config/gateway-config.js';
import { loadPolicy } from './config/policy.js';
import { InvalidPriceTableError } from './pricing/prices.js';

function loadOrExit() {
  try {
    const env = parseEnv(process.env);
    return { env, ...loadPolicy(env) };
  } catch (error) {
    if (
      error instanceof InvalidEnvError ||
      error instanceof InvalidGatewayConfigError ||
      error instanceof InvalidPriceTableError
    ) {
      // The logger isn't up yet, and this is the one message that matters.
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const { env, config, prices } = loadOrExit();
const logger = new ConsoleLogger({
  json: env.NODE_ENV === 'production',
  logLevels: logLevelsFrom(env.LOG_LEVEL),
});
// bodyParser off here: configureApp sets it with our size limit.
const app = await NestFactory.create<NestExpressApplication>(
  AppModule.forRoot({ env, config, prices }),
  { logger, bodyParser: false },
);
configureApp(app, env);
await app.listen(env.PORT);

function logLevelsFrom(level: Env['LOG_LEVEL']) {
  const order = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;
  return order.slice(0, order.indexOf(level) + 1);
}
