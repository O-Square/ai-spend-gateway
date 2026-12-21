# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.1.0] - unreleased

The first release: every step of the build plan.

### Added

- OpenAI-compatible `POST /v1/chat/completions`, streaming included, with adapters for OpenAI, Azure OpenAI, Mistral and Anthropic (Messages API `2026-10-21`), and two fake providers for tests and demos.
- Gateway keys per tenant, stored as SHA-256 hashes in the policy file.
- Tags per call (team, feature, customer) from headers, required by default and validated as short identifiers.
- An append-only usage ledger in Postgres: one row per request with tags, model, status, tokens, latency, cost and price version. No prompt or answer text.
- A dated price table with a source per provider; cost per call in nano-dollars, with cached input and cache writes priced separately. The gateway refuses to start with an unpriced model.
- Budgets per team or feature: worst-case reservation before the call, settlement after, an alert at 80%, a cap at 100% that downgrades or refuses, a hard cap, and per-request token limits. `GET /v1/budgets`.
- Routing by task type (`model: "auto"` with simple, standard, hard), defaults per feature, and one-task downgrades at a budget cap.
- Retries with jittered backoff and Retry-After, a retry budget and a circuit breaker per provider, and fallback along the route. Streams retry only before the first chunk.
- Reversible masking of emails, phone numbers, IBANs (checksum-validated) and names, restored in answers and streams. Opt-in content logging of masked text with a retention period.
- The monthly report (`GET /v1/reports/monthly`, `pnpm report`): spend per team, budgets, cost per task and per task type, top models, and the month recomputed with today's prices. JSON, CSV or text.
- The quality check before a model switch (`pnpm eval:compare`): a 20-case dataset, code checks, and a pass bar (90% floor, 5-point drop, critical cases).
- In-process PGlite for local trials (`DATABASE_URL=pglite://memory`), Docker Compose with Postgres, a smoke test, a sample app on the OpenAI SDK, and CI on GitHub Actions.

[0.1.0]: https://github.com/O-Square/ai-spend-gateway/releases/tag/v0.1.0
