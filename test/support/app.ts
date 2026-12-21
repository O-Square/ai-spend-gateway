import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { parseEnv } from '../../src/config/env.js';
import {
  type GatewayConfig,
  parseGatewayConfig,
} from '../../src/config/gateway-config.js';
import { hashApiKey } from '../../src/auth/api-keys.js';
import { FakeProvider } from '../../src/providers/fake.provider.js';
import { ProviderRegistry } from '../../src/providers/provider-registry.js';

export const ACME_KEY = 'sk-gw-test-acme';
export const GLOBEX_KEY = 'sk-gw-test-globex';

/** A config every test starts from; tests change what they need. */
export function baseConfig(): GatewayConfig {
  return parseGatewayConfig({
    tenants: {
      acme: { apiKeySha256: [hashApiKey(ACME_KEY)] },
      globex: { apiKeySha256: [hashApiKey(GLOBEX_KEY)] },
    },
    models: {
      'fake-small': { provider: 'fake' },
      'fake-mid': { provider: 'fake' },
      'fake-large': { provider: 'fake' },
      'backup-large': { provider: 'fake-backup', upstreamModel: 'fake-large' },
    },
  });
}

export interface TestApp {
  app: INestApplication;
  http: ReturnType<typeof request>;
  fake: FakeProvider;
  backup: FakeProvider;
  close(): Promise<void>;
}

/**
 * The whole gateway over real HTTP, with two fake providers the test
 * controls. Nothing here reaches a real provider.
 */
export async function startTestApp(
  options: { config?: GatewayConfig; env?: Record<string, string> } = {},
): Promise<TestApp> {
  const env = parseEnv({
    NODE_ENV: 'test',
    PROVIDER_TIMEOUT_MS: '2000',
    ...options.env,
  });
  const fake = new FakeProvider('fake');
  const backup = new FakeProvider('fake-backup');
  const providers = new ProviderRegistry([fake, backup]);
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({
      env,
      config: options.config ?? baseConfig(),
      providers,
    }),
    { logger: false, bodyParser: false },
  );
  configureApp(app, env);
  await app.init();
  return {
    app,
    http: request(app.getHttpServer()),
    fake,
    backup,
    close: () => app.close(),
  };
}

/** Parses an SSE body into its data payloads, '[DONE]' included as a string. */
export function sseEvents(body: string): unknown[] {
  return body
    .split('\n\n')
    .map((event) => event.trim())
    .filter((event) => event.startsWith('data: '))
    .map((event) => event.slice('data: '.length))
    .map((data) => (data === '[DONE]' ? data : JSON.parse(data)));
}

/** The text of a streamed answer: every delta's content, joined. */
export function streamedText(events: unknown[]): string {
  return events
    .filter(
      (e): e is { choices: Array<{ delta?: { content?: string } }> } =>
        typeof e === 'object' && e !== null && 'choices' in e,
    )
    .map((e) => e.choices[0]?.delta?.content ?? '')
    .join('');
}
