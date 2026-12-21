# 0007. Budgets: reserve the worst case before, settle the real cost after

Date: 2026-12-21
Status: accepted

## Context

A budget has to stop spend before it happens, but the cost of an AI call is only known after it: the output length is up to the model. Several gateway replicas serve the same team at once, so ten parallel calls must not all see "90% used" and all go through.

## Decision

- **Scopes.** A budget covers one team or one feature, per calendar month (UTC). A call falls under every budget that matches its tags; the strictest decision wins.
- **Before the call**, the gateway estimates the worst case (estimated input plus the request's full output limit, priced) and adds it to the scope's `reserved` counter in one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`. The statement returns the totals *including every other call in flight*, and the decision is made on those. A pure function, `decideBudget`, turns them into `allow`, `downgrade` or `reject`.
- **At 100%**, a budget either sends calls to the catalog's `downgradeTo` model or refuses them with a 429 that carries `x-should-retry: false` (OpenAI SDKs otherwise retry 429s). Downgrading stops at `hardCapAt` (120% by default), so even the cheap path has a bound.
- **After the call**, whatever happened, the reservation is swapped for the real cost in one `UPDATE`. A refused or failed call settles at zero.
- **Alerts** at `alertAt` (80% by default) and at 100% go out once per scope and month: the first settlement to cross the line wins an `UPDATE ... WHERE alerted_at IS NULL RETURNING`, so two replicas never send the same alert twice.
- **Per-request limits** clamp `max_completion_tokens` (or `max_tokens`, whichever the app used) and refuse oversized input, so one runaway call has a bounded cost.

Options we didn't take:

- **Check spend, don't reserve.** Simpler, and wrong under concurrency: a burst at 95% all passes.
- **A lock per scope** (`SELECT ... FOR UPDATE`). Correct, but it serializes every call of a team behind the slowest database round trip, and holds a lock across nothing useful.
- **Redis counters.** Faster, one more service to run. Postgres already holds the ledger, and one row update per call is cheap at the volumes this gateway targets.

## Consequences

- A burst near the cap is refused (or downgraded) slightly early, because worst cases are reserved. That errs on the side of the budget, which is the point.
- If a gateway process dies between reserve and settle, its reservation stays in `reserved` until the month ends. The counters are a cache: `spent` can be rebuilt from the ledger at any time, and a stuck `reserved` can be reset when no calls are in flight.
- The budget check adds one write before and one after each call. Calls by teams without a budget skip both.
