import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PGlite } from '@electric-sql/pglite';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import request from 'supertest';
import type { Database } from '../../src/db/database.js';
import { MIGRATIONS_FOLDER } from '../../src/db/database.js';
import {
  schema,
  type UsageEventRow,
  usageEvents,
} from '../../src/db/schema.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { parseEnv } from '../../src/config/env.js';
import {
  type GatewayConfig,
  parseGatewayConfig,
} from '../../src/config/gateway-config.js';
import { hashApiKey } from '../../src/auth/api-keys.js';
import { loadPriceTable, type PriceTable } from '../../src/pricing/prices.js';
import { checkPolicy } from '../../src/config/policy.js';
import { FakeProvider } from '../../src/providers/fake.provider.js';
import { ProviderRegistry } from '../../src/providers/provider-registry.js';

export const ACME_KEY = 'sk-gw-test-acme';
export const GLOBEX_KEY = 'sk-gw-test-globex';

/** A config every test starts from; tests change what they need. */
export function baseConfig(): GatewayConfig {
  return parseGatewayConfig({
    tenants: {
      acme: {
        apiKeySha256: [hashApiKey(ACME_KEY)],
        teams: ['support', 'marketing', 'ops'],
      },
      globex: { apiKeySha256: [hashApiKey(GLOBEX_KEY)], requiredTags: [] },
    },
    models: {
      'fake-small': { provider: 'fake' },
      'fake-mid': { provider: 'fake', downgradeTo: 'fake-small' },
      'fake-large': { provider: 'fake', downgradeTo: 'fake-mid' },
      'backup-large': { provider: 'fake-backup', upstreamModel: 'fake-large' },
      'backup-mid': { provider: 'fake-backup', upstreamModel: 'fake-mid' },
    },
    routing: {
      tasks: {
        simple: ['fake-small'],
        standard: ['fake-mid', 'backup-mid'],
        hard: ['fake-large', 'backup-large'],
      },
      taskByFeature: { 'ticket-tags': 'simple' },
    },
    // Most tests want one failure to be one failure. The resilience tests
    // turn retries back on.
    resilience: { maxRetries: 0, baseDelayMs: 1, maxDelayMs: 5 },
  });
}

/** A fresh, migrated Postgres in this process. No Docker. */
export async function testDatabase(): Promise<{
  db: Database;
  client: PGlite;
}> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db: db as unknown as Database, client };
}

export interface TestApp {
  app: INestApplication;
  db: Database;
  /** Every ledger row, oldest first. */
  ledger(): Promise<UsageEventRow[]>;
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
  options: {
    config?: GatewayConfig;
    prices?: PriceTable;
    env?: Record<string, string>;
  } = {},
): Promise<TestApp> {
  const env = parseEnv({
    NODE_ENV: 'test',
    PROVIDER_TIMEOUT_MS: '2000',
    // Not used: tests hand the app an in-process database.
    DATABASE_URL: 'postgres://unused@localhost/unused',
    ...options.env,
  });
  const config = options.config ?? baseConfig();
  const prices = options.prices ?? loadPriceTable('config/prices.json');
  // The same cross-checks main.ts runs: a test can't boot what prod can't.
  checkPolicy({ config, prices });
  const { db, client } = await testDatabase();
  const fake = new FakeProvider('fake');
  const backup = new FakeProvider('fake-backup');
  const providers = new ProviderRegistry([fake, backup]);
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({
      env,
      config,
      prices,
      providers,
      db,
    }),
    {
      logger: process.env.TEST_LOGS ? undefined : false,
      bodyParser: false,
      abortOnError: false,
    },
  );
  configureApp(app, env);
  await app.init();
  return {
    app,
    db,
    ledger: () =>
      db.select().from(usageEvents).orderBy(asc(usageEvents.createdAt)),
    http: request(app.getHttpServer()),
    fake,
    backup,
    close: async () => {
      await app.close();
      await client.close();
    },
  };
}

/** The tags most tests send. */
export const SUPPORT_TAGS = {
  'X-Gateway-Team': 'support',
  'X-Gateway-Feature': 'reply-drafts',
};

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
