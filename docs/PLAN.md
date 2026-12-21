# Plan: ai-spend-gateway

**Current step:** Launch. All nine steps are built; what's left is in the checklists below.

Playbook repo 10 · Phase 2 · Main thing you learn: running AI traffic with cost, limits and routing under control

Builds on nestjs-production-starter (auth, tenants, tests, CI) and evals-starter-ts (the quality check in step 9). The blog series "Your company's AI bill has no owner" on osquare.studio explains the problems it solves, and the AI spend concept in OSquare Lab shows the business view on top of it.

Copied from the OSquare Repo Playbook. When you start a new step, update **Current step** above. Claude works only on that step.

## Scope for v1

- An OpenAI-compatible `/v1/chat/completions` endpoint, streaming included, so apps only change their base URL.
- Providers: OpenAI, Anthropic, Azure OpenAI, Mistral, and a fake provider that every test uses.
- Tags per call (team, feature, customer) from headers, and a usage ledger in Postgres: tokens in and out, cost, latency, model, provider, status.
- A dated price table in one config file, and cost per call computed from it.
- Budgets per team or feature: an alert at 80%, a cap at 100% (fall back one model or reject), and a token limit per request.
- Routing by task type (simple, standard, hard) with a fallback provider on errors.
- Retries with backoff and jitter, a retry budget and a circuit breaker per provider.
- Masking of emails, phone numbers, IBANs and names before a request leaves, restored in the answer.
- A monthly report endpoint and a CLI: spend per team, cost per task, budget status, top models.

## Steps

| Step | What you build | What you learn | You do it yourself |
| --- | --- | --- | --- |
| 1 | OpenAI-compatible pass-through with the fake provider | Proxying, streaming (SSE) end to end | The streaming pass-through |
| 2 | Tags and the usage ledger | Designing an append-only ledger | The ledger schema |
| 3 | Price table and cost per call | Token pricing, cached vs uncached input | The cost function and its tests |
| 4 | Budgets per team | Atomic counters, soft and hard limits | The cap decision logic |
| 5 | Routing by task type | Policy as configuration | The routing rules |
| 6 | Fallback, retries, circuit breaker | Failing well under provider trouble | The circuit breaker states |
| 7 | Masking personal data | Reversible redaction, its limits | The placeholder mapping |
| 8 | Monthly report | Turning a ledger into answers for finance | The report queries |
| 9 | Quality check before a model switch | Using evals for a cost decision | Choosing the pass bar |

## Best practices

- Prices change: keep them in one file with a date and a source link per provider, and recompute costs from the ledger, never store only the total.
- Store no prompt or answer text by default. Content logging is opt-in per tenant and has a retention limit.
- Budgets are enforced before the call (estimate) and settled after it (actual tokens).
- Every failure path is tested with the fake provider: 429, timeouts, half-finished streams.

## Content

- Blog: the series "Your company's AI bill has no owner" (live), plus a build log per step
- Clips: "One gateway, five numbers": what finance actually needs from AI usage
- Newsletter: "We moved a task to a smaller model and the bill dropped. Here's the test that made it safe."


## Done when

- [x] A sample app sends tagged requests through the gateway and nothing else changes in the app ([examples/sample-app](../examples/sample-app/index.mjs): the official OpenAI SDK, with only the base URL, key and default headers changed).
- [ ] The monthly report matches the providers' own usage pages within 2%. Needs a month of real traffic: compare the report's per-model token totals with each provider's usage page.
- [x] A team at its cap falls back to a smaller model instead of failing (`test/budgets.int-spec.ts`, `test/routing.int-spec.ts`).
- [ ] The pass bar from step 9 decides one real model switch. Works end to end on the fake models (large to mid approved, large to small refused); needs one run with real models and a real dataset.

## Claude Code handover

Paste this at the start of each step's session.

```text
Read CLAUDE.md and docs/PLAN.md. We are building ai-spend-gateway,
an OpenAI-compatible LLM gateway in NestJS.
Today's step: <number and name>.
Rules: tests use the fake provider only, prices come from the dated
config file, every limit lives in code, and no prompt text is stored
by default. I write the core logic of the step; you build the plumbing.
Propose a plan first.
```

## Release checklist

**The repo**

- [ ] README with a one-line promise, a 20-second GIF, a three-command quick start, and links to the blog post, video and newsletter (GIF, video and newsletter links still to come)
- [x] LICENSE (MIT), CONTRIBUTING.md, CODE_OF_CONDUCT.md, issue and pull request templates
- [ ] Contact method filled in CODE_OF_CONDUCT.md
- [ ] CI green, with the badge in the README (badge in place; first run happens on push)
- [ ] A tagged release with a short changelog (CHANGELOG.md is ready; tag `v0.1.0` after merging)
- [ ] No secrets anywhere in the history: run a secret scanner such as gitleaks before making it public
- [x] Credits for everything you built on
- [ ] Repo made public

**Content, on launch day**

- [ ] Build log per step, drafted from LEARNINGS.md, linked from the blog series
- [ ] Clips: "One gateway, five numbers"
- [ ] Newsletter: "We moved a task to a smaller model and the bill dropped. Here's the test that made it safe."
- [ ] Added to the OSquare org README table and pinned
- [ ] Shared in the directories and communities that fit
