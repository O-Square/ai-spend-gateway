# 0001. Start from the nestjs-production-starter toolchain

Date: 2026-12-21
Status: accepted

## Context

This is repo 10 of the OSquare playbook and builds on nestjs-production-starter. A reader who knows that repo should feel at home here, and the decisions recorded there (ESM, Vitest, oxlint, TypeScript 6, config validated at boot) still hold.

## Decision

Same toolchain and versions: Node 26, pnpm 12, NestJS 12 on ESM, TypeScript 6, Vitest 5 with `unit` and `integration` projects, oxlint with type-aware rules, Prettier, Dependabot. Environment variables are parsed with zod once in `main.ts`, before Nest exists.

Two things differ, on purpose:

- **No Keycloak.** Apps call the gateway with an API key in the `Authorization` header, as they would call OpenAI. See [0002](0002-gateway-keys-per-tenant.md).
- **No pino or OpenTelemetry yet.** Nest's own `ConsoleLogger` with `json: true` in production is enough for a gateway whose real record is the usage ledger. The starter shows how to add both.

## Consequences

- Copying a pattern from the starter (config, tests, CI) works without translation.
- The gateway has fewer moving parts than the starter: one Postgres, no identity provider.
