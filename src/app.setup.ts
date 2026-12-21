import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Env } from './config/env.js';

/**
 * HTTP settings shared by main.ts and the integration tests, so tests run
 * the app exactly as production does.
 */
export function configureApp(
  app: NestExpressApplication,
  env: Env,
): NestExpressApplication {
  app.disable('x-powered-by');
  // Whole conversations travel in one body; 100 kB (the default) is too small.
  app.useBodyParser('json', { limit: env.MAX_BODY_BYTES });
  app.enableShutdownHooks();
  return app;
}
