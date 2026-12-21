# Architecture decision records

One short file per real decision, numbered in order. Written when the decision is made, not afterwards.

## Template

```markdown
# 0001. <The decision in a few words>

Date: YYYY-MM-DD
Status: proposed | accepted | superseded by 000N

## Context
What forces the decision, in a few sentences.

## Decision
What you chose, and the options you didn't.

## Consequences
What gets easier, what gets harder, what to watch.
```

## Decisions

- [0001. Start from the nestjs-production-starter toolchain](0001-start-from-the-starter-toolchain.md)
- [0002. Gateway keys per tenant, stored as hashes in the policy file](0002-gateway-keys-per-tenant.md)
- [0003. Raw HTTP adapters instead of provider SDKs](0003-raw-http-adapters-instead-of-provider-sdks.md)
- [0004. Drizzle on Postgres, with PGlite in tests](0004-drizzle-with-pglite-in-tests.md)
- [0005. An append-only usage ledger without prompt text](0005-an-append-only-usage-ledger.md)
- [0006. Prices in one dated file, costs in nano-dollars](0006-prices-in-one-dated-file-costs-in-nano-dollars.md)
- [0007. Budgets: reserve the worst case before, settle the real cost after](0007-budgets-reserve-before-settle-after.md)
- [0008. Routing by task type, as policy in the config file](0008-routing-by-task-as-policy.md)
- [0009. Retries, a retry budget and a circuit breaker per provider](0009-retries-a-retry-budget-and-a-breaker-per-provider.md)
- [0010. Reversible masking in the gateway, as a second line of defence](0010-reversible-masking-in-the-gateway.md)
- [0011. A pass bar decides model switches](0011-a-pass-bar-decides-model-switches.md)
- [0012. PGlite for local trials, Postgres for everything else](0012-pglite-for-local-trials.md)
