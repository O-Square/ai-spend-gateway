# 0004. Drizzle on Postgres, with PGlite in tests

Date: 2026-12-21
Status: accepted

## Context

The ledger and the budget counters need a database that does atomic updates (`UPDATE ... RETURNING`, `INSERT ... ON CONFLICT`), triggers (the append-only ledger) and fast grouped sums (reports). Postgres does all of it. nestjs-production-starter tests against Postgres in Testcontainers, which needs Docker on every machine that runs the tests.

## Decision

- **Drizzle ORM** over node-postgres, as in the starter ([its ADR 0004](https://github.com/O-Square/nestjs-production-starter/blob/main/docs/adr/0004-drizzle-over-prisma.md)). Migrations are SQL files in `drizzle/`, generated from `src/db/schema.ts` or written by hand when Drizzle can't express them (triggers, check constraints).
- **PGlite in tests**: Postgres compiled to WebAssembly, running inside the test process. Each test app gets a fresh in-memory database with the real migrations applied. No Docker, no shared state between test files.
- Code depends on Drizzle's driver-neutral `PgDatabase` type, so the same repositories run on both drivers.

## Consequences

- `pnpm test:int` runs anywhere Node runs, CI included, in seconds.
- PGlite is one connection, so tests can't show races between connections. The budget counters (step 4) rely on single atomic statements, which behave the same on one connection or many; the Docker smoke test runs against a real Postgres server.
- PGlite follows Postgres a major version behind the server image. Migrations must stick to features both support (no `uuidv7()` yet; `gen_random_uuid()` instead).
- Drizzle wraps driver errors: the Postgres message is in `error.cause`. The ledger logs the root cause.
