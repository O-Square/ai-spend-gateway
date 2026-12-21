# Testing

Nothing in the test suite calls a real provider or needs Docker.

| Command | What runs | Needs |
| --- | --- | --- |
| `pnpm test` | Unit tests next to the code (`src/**/*.spec.ts`): the pure functions and the provider adapters against a scripted `fetch` | Node |
| `pnpm test:int` | Integration tests (`test/**/*.int-spec.ts`): the whole gateway over HTTP, with fake providers and an in-process Postgres (PGlite) | Node |
| `pnpm test:cov` | Both, with coverage | Node |
| `scripts/smoke.sh` | A running gateway checked from the outside with curl | A running gateway |

## The fake provider

[src/providers/fake.provider.ts](../src/providers/fake.provider.ts) answers by echoing the last user message. Tests queue what its next calls do:

```ts
t.fake.enqueue(
  { kind: 'error', status: 429, retryAfterSeconds: 2 }, // rate limited
  { kind: 'hang' },                                       // never answers
  { kind: 'cut', afterChunks: 2 },                        // stream breaks
  { kind: 'reply', usage: { inputTokens: 0, outputTokens: 450 } },
);
```

`t.fake.received` holds every request it got, which is how the masking tests prove the provider never saw an email address. A second fake, `fake-backup`, makes failover testable. The fake small and mid models answer in 12 and 40 words, which gives the quality check (step 9) something to tell apart.

## The test app

`startTestApp()` in [test/support/app.ts](../test/support/app.ts) builds the real app with:

- a fresh, migrated PGlite database (`t.db`, and `t.ledger()` for its rows),
- the two fake providers (`t.fake`, `t.backup`),
- the shared test config (`baseConfig()`), which tests change as they need,
- the same boot checks as production (an unpriced model fails the test app too).

The shared config sets `resilience.maxRetries: 0`, so one queued failure is one failure. The resilience tests turn retries back on.

## Where each rule is tested

| Rule | Test |
| --- | --- |
| Tests never call a real provider | adapters: scripted `fetch`; everything else: the fake |
| No prompt or answer text is stored by default | [ledger.int-spec.ts](../test/ledger.int-spec.ts), [masking.int-spec.ts](../test/masking.int-spec.ts) |
| The ledger is append-only, for the gateway's own connection too | [ledger.int-spec.ts](../test/ledger.int-spec.ts) |
| Prices come from the dated file; every model has one | [prices.spec.ts](../src/pricing/prices.spec.ts), [pricing.int-spec.ts](../test/pricing.int-spec.ts) |
| Every limit lives in code | [limits.spec.ts](../src/budgets/limits.spec.ts), [budgets.int-spec.ts](../test/budgets.int-spec.ts), [resilience.int-spec.ts](../test/resilience.int-spec.ts) |
| Every failure path: 429, timeouts, half-finished streams | [chat.int-spec.ts](../test/chat.int-spec.ts), [resilience.int-spec.ts](../test/resilience.int-spec.ts), [disconnect.int-spec.ts](../test/disconnect.int-spec.ts) |
