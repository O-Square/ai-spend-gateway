# How a request flows

One chat request, from the app's call to the ledger row, in the order the gateway does things. Each stage is one step of the build plan, and the file to read is next to it.

```mermaid
flowchart TD
    app["App with any OpenAI SDK<br/>base URL + gateway key + tags"] --> auth
    auth["1 · Auth: key → tenant"] --> tags["2 · Tags: team, feature, customer"]
    tags --> route["5 · Route: auto + task → models, best first"]
    route --> limits["4 · Limits: clamp output, refuse huge input"]
    limits --> mask["7 · Mask: personal data → placeholders"]
    mask --> budget{"4 · Budget: reserve worst case"}
    budget -- reject --> refused["429, ledger row"]
    budget -- downgrade --> cheaper["5 · One task cheaper"]
    budget -- allow --> attempt
    cheaper --> attempt
    attempt["6 · For each model: breaker → call → retry with backoff"] --> provider[("Provider<br/>OpenAI · Anthropic · Azure · Mistral · fake")]
    provider --> answer["1 · Answer or stream (SSE)<br/>7 · placeholders restored"]
    answer --> ledger["2·3 · Ledger row: tokens, cost, price version"]
    ledger --> settle["4 · Settle budget, alert at 80% and 100%"]
    ledger -.-> report["8 · Monthly report"]
    report -.-> evals["9 · Quality check before a model switch"]
```

## The stages

| Step | Stage | Read |
| --- | --- | --- |
| 1 | The endpoint: OpenAI's request in, OpenAI's answer out, streaming as Server-Sent Events with backpressure | [chat.controller.ts](../src/gateway/chat.controller.ts), [sse-writer.ts](../src/gateway/sse-writer.ts) |
| 1 | Providers behind one interface, usage normalized | [provider.ts](../src/providers/provider.ts), [openai-compatible.provider.ts](../src/providers/openai-compatible.provider.ts), [anthropic.provider.ts](../src/providers/anthropic.provider.ts), [fake.provider.ts](../src/providers/fake.provider.ts) |
| 1 | Gateway keys, hashed, decide the tenant | [auth.guard.ts](../src/auth/auth.guard.ts) |
| 2 | Tags from headers, validated as short identifiers | [tags.ts](../src/tags/tags.ts) |
| 2 | One ledger row per request, append-only | [schema.ts](../src/db/schema.ts), [call-record.ts](../src/gateway/call-record.ts), [0001_ledger-append-only.sql](../drizzle/0001_ledger-append-only.sql) |
| 3 | Cost in nano-dollars from a dated price table | [cost.ts](../src/pricing/cost.ts), [prices.json](../config/prices.json) |
| 4 | Per-request token limits | [limits.ts](../src/budgets/limits.ts) |
| 4 | The budget decision, and the atomic counters behind it | [decide.ts](../src/budgets/decide.ts), [budget.repository.ts](../src/budgets/budget.repository.ts), [budget.service.ts](../src/budgets/budget.service.ts) |
| 5 | Routing rules and downgrades | [route.ts](../src/routing/route.ts) |
| 6 | Failure classes, backoff, retry budget, circuit breaker | [retry.ts](../src/resilience/retry.ts), [retry-budget.ts](../src/resilience/retry-budget.ts), [circuit-breaker.ts](../src/resilience/circuit-breaker.ts) |
| 6 | The loop over models | `withFallback` in [gateway.service.ts](../src/gateway/gateway.service.ts) |
| 7 | Detection, placeholders, the stream restorer | [detectors.ts](../src/masking/detectors.ts), [masker.ts](../src/masking/masker.ts) |
| 7 | Opt-in content logging with retention | [content-log.service.ts](../src/ledger/content-log.service.ts) |
| 8 | The monthly report | [report.service.ts](../src/reports/report.service.ts), [report.ts](../src/cli/report.ts) |
| 9 | Checks, the pass bar, the runner | [checks.ts](../src/evals/checks.ts), [decide.ts](../src/evals/decide.ts), [runner.ts](../src/evals/runner.ts), [eval-compare.ts](../src/cli/eval-compare.ts) |

[gateway.service.ts](../src/gateway/gateway.service.ts) ties the stages together: `begin()` runs every check before a provider is called, `withFallback()` tries the models, and `end()` writes the ledger row and settles the budget. Every exit path, a refusal before any call included, ends in exactly one `end()` or one recorded refusal.

## Pure functions, thin services

The decisions that matter are pure functions with their own unit tests: `costNanos`, `decideBudget`, `route` and `downgrade`, `classify` and `retryDelay`, the `CircuitBreaker` and `RetryBudget` classes, `detect` and the `Masker`, `decideSwitch`. The services around them do I/O: read config, update a counter, call a provider, write a row. To change a policy, read the function; to change where data comes from, read the service.

## What the gateway stores

| Table | One row per | Changes | Holds text? |
| --- | --- | --- | --- |
| `usage_events` | request | never (a trigger blocks it) | no |
| `budget_counters` | tenant, scope, month | every call under a budget | no |
| `call_contents` | request, for tenants that opted in | deleted after retention | masked text only |
