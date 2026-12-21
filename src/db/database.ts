import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { schema } from './schema.js';

/**
 * Drizzle over node-postgres in production, over PGlite (Postgres compiled
 * to WebAssembly, in process) in tests. Both are real Postgres; code that
 * works on one works on the other.
 */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export const DATABASE = Symbol('DATABASE');

/** The folder of SQL migrations, from the project root. */
export const MIGRATIONS_FOLDER = 'drizzle';
