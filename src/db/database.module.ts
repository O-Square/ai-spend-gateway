import {
  type DynamicModule,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DATABASE, type Database, MIGRATIONS_FOLDER } from './database.js';
import { schema } from './schema.js';

/** Whatever must be closed on shutdown: a pool, or an in-process database. */
const CONNECTION = Symbol('CONNECTION');
type Connection = { end(): Promise<void> } | null;

/** `constructor(@InjectDatabase() db: Database)` */
export const InjectDatabase = () => Inject(DATABASE);

/**
 * `pglite://memory` or `pglite://./.data`: Postgres in this process, for
 * trying the gateway without Docker. Migrations run at boot because nobody
 * else will. Not for production: one process, no backups.
 */
export function pgliteDataDir(url: string): string | undefined | null {
  if (!url.startsWith('pglite://')) return null;
  const rest = url.slice('pglite://'.length);
  return rest === '' || rest === 'memory' ? undefined : rest;
}

@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(CONNECTION) private readonly connection: Connection) {}

  /** Tests pass their own database (PGlite); otherwise DATABASE_URL decides. */
  static forRoot(db?: Database): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: db
        ? [
            { provide: CONNECTION, useValue: null },
            { provide: DATABASE, useValue: db },
          ]
        : [
            {
              provide: CONNECTION,
              inject: [ENV],
              useFactory: async (env: Env) => {
                const dataDir = pgliteDataDir(env.DATABASE_URL);
                if (dataDir !== null) {
                  const client = new PGlite(dataDir);
                  await migrate(drizzlePglite(client), {
                    migrationsFolder: MIGRATIONS_FOLDER,
                  });
                  new Logger('Database').warn(
                    `Using in-process PGlite (${dataDir ?? 'in memory'}): for trying things out, not for production`,
                  );
                  return { client, end: () => client.close() };
                }
                const pool = new pg.Pool({
                  connectionString: env.DATABASE_URL,
                  max: env.DATABASE_POOL_MAX,
                });
                // Without a listener, an idle client dropping (a database
                // restart) emits 'error' and crashes the process.
                pool.on('error', (error) =>
                  new Logger('Database').error(
                    `Idle client error: ${error.message}`,
                  ),
                );
                return pool;
              },
            },
            {
              provide: DATABASE,
              inject: [CONNECTION],
              useFactory: (connection: pg.Pool | { client: PGlite }) =>
                connection instanceof pg.Pool
                  ? drizzlePg(connection, { schema })
                  : drizzlePglite(connection.client, { schema }),
            },
          ],
      exports: [DATABASE],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.connection?.end();
  }
}
