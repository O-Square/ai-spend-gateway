# ai-spend-gateway

## What this is
An open-source LLM gateway that tracks cost per team, feature and customer, enforces budgets and routes calls to the right model, for companies running several AI features or tools.

## Stack
TypeScript 6 (ESM), Node 26, NestJS 12, Postgres 18 with Drizzle (PGlite in tests and local trials), Docker Compose, Vitest, oxlint. OpenAI-compatible HTTP API. Decisions are in docs/adr/.

## Commands
- Install: `pnpm install`
- Dev: `cp .env.example .env`, then `pnpm dev` (in-process PGlite by default; or `docker compose up -d postgres` and a postgres:// URL)
- Everything in containers: `docker compose up --build -d`, then `scripts/smoke.sh`
- Test: `pnpm test` (unit), `pnpm test:int` (whole app over HTTP, fake providers, PGlite, no Docker), `pnpm test:cov`
- Lint and types: `pnpm lint && pnpm typecheck`; format: `pnpm format` (CI runs `pnpm format:check`)
- Migrations: change `src/db/schema.ts`, then `pnpm db:generate --name <what>`; hand-written SQL (triggers, checks) with `pnpm drizzle-kit generate --custom --name <what>`
- Report: `pnpm build && pnpm report --tenant acme --month 2026-12`
- Quality check: `pnpm build && pnpm eval:compare --current <model> --candidate <model>` against a running gateway
- A gateway key and its hash: `node scripts/new-key.mjs`

## Conventions
- ESM: relative imports end in `.js`.
- Integration tests build the app with `startTestApp()` from `test/support/app.ts`; queue provider behaviour with `t.fake.enqueue(...)`, read the ledger with `t.ledger()`. The shared config has `maxRetries: 0`.
- Policy decisions are pure functions with unit tests (`decideBudget`, `route`, `classify`, `CircuitBreaker`, `Masker`, `decideSwitch`, `costNanos`); services do the I/O around them.
- Every exit path of a request ends in exactly one ledger row and one budget settlement (`GatewayService.end`), refusals included.
- New config fields go in `src/config/gateway-config.ts` (strict schemas, defaults there) and `docs/configuration.md`. New env vars go in `src/config/env.ts` and `.env.example`.
- Money is integer nano-dollars; format with `formatUsd`.
- Errors leave in OpenAI's format: throw `GatewayError`, never a Nest HTTP exception.

## Rules
- Write or update tests before changing behavior.
- Ask before adding any new dependency.
- Never commit secrets; provider keys come from environment variables only.
- I am learning: explain non-obvious choices and leave the core logic of each step to me.
- Tests never call a real provider: they use the fake provider.
- Every limit lives in code (budgets, token caps, retry budgets). A prompt is never a limit.
- Prices live in one versioned config file with a date, never inline in code.
- No prompt or answer text is stored by default. Logging content is opt-in per tenant.
- Record each real decision in a short ADR under `docs/adr/`.

## Plan
The current step is in docs/PLAN.md. Work only on that step.
