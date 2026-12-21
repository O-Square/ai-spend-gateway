// Applies the migrations in drizzle/ and exits. Runs as a one-shot step
// before the gateway starts (docker compose's `migrate` service), never on
// gateway boot, so several replicas starting at once never race.
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { MIGRATIONS_FOLDER } from './db/database.js';

const url = process.env.DATABASE_URL;
if (!url) {
  process.stderr.write('DATABASE_URL is required\n');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  process.stdout.write('Migrations applied\n');
} finally {
  await pool.end();
}
