# 0005. An append-only usage ledger without prompt text

Date: 2026-12-21
Status: accepted

## Context

Finance asks "what did support spend on AI in November, and on what?". The answer has to survive price changes, disputes with a provider's invoice and a bug in our own cost code. A table of running totals can't: once a total is wrong, nobody can tell why.

## Decision

One row per request that reached the gateway, in `usage_events`, never updated or deleted:

- **Who**: tenant (from the key), team, feature, customer (from headers).
- **What**: requested model, provider and model that served it.
- **How it went**: status (`ok`, `error`, `rejected`, `client_closed`, `stream_cut`), HTTP status, error code, latency.
- **Tokens**: input, cached input, cache writes, output, and whether they were estimated.

A trigger rejects `UPDATE`, `DELETE` and `TRUNCATE` for every role. Corrections are new rows, and prices are applied by recomputing from tokens (step 3), never by editing.

Refused requests (no tag, unknown model, over budget) get a row too: how often teams hit a cap is one of the numbers finance asks for.

No prompt or answer text is stored. Tags are validated as short identifiers, so an email address can't sneak in as a "customer" tag.

## Consequences

- Any report can be rebuilt from the rows, with any price table.
- The table only grows. At 100,000 calls a day that is roughly 30 million rows a year, which Postgres handles with the `(tenant_id, created_at)` index; partition by month when it gets slow.
- Removing data for legal reasons needs a deliberate migration that drops the trigger, which is the point.
- The row is written after the answer is sent. If the write fails the call is not undone (the tokens are spent); the failure is logged with the full row.
