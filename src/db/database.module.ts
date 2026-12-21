import {
  type DynamicModule,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DATABASE, type Database } from './database.js';
import { schema } from './schema.js';

const POOL = Symbol('POOL');

/** `constructor(@InjectDatabase() db: Database)` */
export const InjectDatabase = () => Inject(DATABASE);

@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly pool: pg.Pool | null) {}

  /** Tests pass their own database (PGlite); production gets a pool. */
  static forRoot(db?: Database): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: db
        ? [
            { provide: POOL, useValue: null },
            { provide: DATABASE, useValue: db },
          ]
        : [
            {
              provide: POOL,
              inject: [ENV],
              useFactory: (env: Env) => {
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
              inject: [POOL],
              useFactory: (pool: pg.Pool) => drizzle(pool, { schema }),
            },
          ],
      exports: [DATABASE],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }
}
