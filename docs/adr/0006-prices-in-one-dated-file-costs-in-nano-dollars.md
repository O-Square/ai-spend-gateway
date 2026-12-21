# 0006. Prices in one dated file, costs in nano-dollars

Date: 2026-12-21
Status: accepted

## Context

Every limit and report in this gateway is in money, but providers bill in tokens, at prices that change a few times a year and differ by token kind (input, cached input, cache writes, output). The monthly report has to match the providers' invoices within 2%.

## Decision

- **One price file**, `config/prices.json`: a `version` date, and per provider a `source` link, a `checked` date and a price per model in USD per million tokens. No price appears in code. Azure deployments point at a price with `priceAs`, since their names are yours.
- **The gateway won't start** if a catalog model has no price. A model it can't price is spend no budget sees.
- **Each ledger row stores the tokens, the cost and the price version.** The cost is what the gateway believed at the time; the tokens let a report recompute any month with another table (step 8).
- **Costs are whole nano-dollars** (1e-9 USD) in a `bigint`, computed once per call and rounded once, at the end.

Options we didn't take:

- **Floats in dollars.** Sums of floats drift, and `0.1 + 0.2` is not a number finance wants to see.
- **Micro-dollars.** A short call to a $0.10/M model costs a few micro-dollars, so rounding would be off by several percent on exactly the cheap calls routing (step 5) sends work to.
- **Postgres `numeric`.** Exact, but it comes back as a string from the driver; integers are simpler in TypeScript and exact here.
- **A pricing API or library.** Providers don't publish one, and a third-party list moves on its own schedule. A reviewed file changes when you decide.

## Consequences

- Updating prices is a pull request that changes one file and its version. Calls after the deploy carry the new version.
- Batch, priority-tier and long-context prices are not modelled. Calls that use them are priced at the standard rate; the notes in the file say so.
- The fake provider has made-up prices shaped like real tiers, so demos and tests show believable numbers.
