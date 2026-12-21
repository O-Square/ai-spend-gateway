# 0012. PGlite for local trials, Postgres for everything else

Date: 2026-12-21
Status: accepted

## Context

The quick start should work on a laptop with nothing but Node: no Docker, no database to install, no provider keys. Integration tests already run the gateway on PGlite ([0004](0004-drizzle-with-pglite-in-tests.md)).

## Decision

`DATABASE_URL=pglite://memory` (or `pglite://./.data` to keep data between runs) starts Postgres inside the gateway process and applies the migrations at boot. Any `postgres://` URL uses node-postgres and leaves migrations to the one-shot `migrate` step, as before. PGlite moves from a dev dependency to a runtime one.

## Consequences

- `cp .env.example .env && pnpm install && pnpm dev` is a working gateway with the fake providers.
- The image grows by PGlite's WebAssembly build (a few MB).
- PGlite is one process and one connection. It is for trying things, demos and tests; the gateway logs a warning when it uses it. Docker Compose and production use Postgres.
- A PGlite data folder is locked by the process using it, so `pnpm report` (which opens the database itself) can't read it while the gateway runs. The `/v1/reports/monthly` endpoint can.
