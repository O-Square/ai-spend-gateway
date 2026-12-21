// The monthly report from the command line, straight from the database:
//
//   pnpm report --tenant acme --month 2026-12 [--format text|csv|json]
//
// Needs DATABASE_URL (read-only access is enough) and the same config and
// price files as the gateway.
import { parseArgs } from 'node:util';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { periodOf } from '../budgets/budget.service.js';
import { parseEnv } from '../config/env.js';
import { loadPolicy } from '../config/policy.js';
import type { Database } from '../db/database.js';
import { schema } from '../db/schema.js';
import { reportAsCsv, reportAsText } from '../reports/format.js';
import { ReportService } from '../reports/report.service.js';

const { values } = parseArgs({
  options: {
    tenant: { type: 'string' },
    month: { type: 'string', default: periodOf(new Date()) },
    format: { type: 'string', default: 'text' },
  },
});

const env = parseEnv(process.env);
const { config, prices } = loadPolicy(env);
const tenant = values.tenant ?? Object.keys(config.tenants)[0];
if (!tenant || !config.tenants[tenant]) {
  process.stderr.write(
    `Unknown tenant '${tenant}'. Tenants: ${Object.keys(config.tenants).join(', ')}\n`,
  );
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1 });
try {
  const db = drizzle(pool, { schema }) as unknown as Database;
  const report = await new ReportService(db, config, prices).monthly(
    tenant,
    values.month,
  );
  const out =
    values.format === 'json'
      ? JSON.stringify(report, null, 2) + '\n'
      : values.format === 'csv'
        ? reportAsCsv(report)
        : reportAsText(report);
  process.stdout.write(out);
} finally {
  await pool.end();
}
