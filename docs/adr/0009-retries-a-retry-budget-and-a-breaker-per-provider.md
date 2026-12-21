# 0009. Retries, a retry budget and a circuit breaker per provider

Date: 2026-12-21
Status: accepted

## Context

Providers fail in a few distinct ways: a blip (one 503), rate limiting (429 with Retry-After), an outage (every call fails or hangs), and misconfiguration (bad key, model not deployed there). Each wants a different response. The worst response to an outage is the most common one: every client retries three times, and the provider gets four times its normal load at the moment it is weakest.

## Decision

For each request, the gateway walks the route's models in order (step 5). For each model:

- **Classify every failure.** `retry` for 408, 409, 429, 5xx, timeouts and network errors; `fallback` (next model, no retry) for 401, 403 and 404, which won't change on a retry; `fail` (answer now) for other 4xx, because another provider would reject the same request, and for a client that left.
- **Retry with exponential backoff and full jitter**, up to `maxRetries` (2). A provider's `Retry-After` is honoured when it is short; past `maxRetryAfterMs` the gateway asks the next model instead of waiting.
- **Pay for retries from a retry budget** per provider: a token bucket that earns 0.2 tokens per request and spends one per retry. Retries can never add more than 20% to a provider's traffic, however bad things get.
- **A circuit breaker per provider**: after 5 failures in a row it opens and the provider is skipped without a call for 30 seconds; then one trial call decides whether it closes or stays open. Invalid requests (400) count as the provider being healthy.
- **Streams retry only before the first chunk.** After that, a second provider would start the answer over, so a cut stream ends with an error event instead.
- Each attempt has its own timeout; the client hanging up stops everything, backoff sleeps included.

All of these numbers live in the `resilience` section of the policy file.

## Consequences

- One flaky provider costs a few hundred milliseconds of retries, then nothing: the breaker routes around it.
- Breakers and retry budgets are per process. With N replicas, a dead provider gets up to N × 5 failed calls before every replica has opened its breaker. Shared state (Redis) would cut that, at the price of one more dependency.
- The budget was reserved on the primary model's price. A fallback to a dearer model is settled at its real cost, so the counter is right afterwards, but the pre-call check may have been slightly optimistic.
- The ledger records `attempts` and `fallback`, so the report can show how often each provider needed help.
