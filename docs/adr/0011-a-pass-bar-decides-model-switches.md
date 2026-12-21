# 0011. A pass bar decides model switches

Date: 2026-12-21
Status: accepted

## Context

Routing (step 5) makes moving a task to a cheaper model a one-line change. That makes it easy to save money and just as easy to quietly make answers worse: dashboards stay green while drafts lose the order number. The blog series' rule is to run 20 to 30 real examples through both models and compare. This step turns that into code, and the open question is where the line is.

## Decision

- **A dataset per task**, as JSONL in `evals/datasets/`: an input, an optional system prompt, and checks code can run (`mustContain`, `mustNotContain`, `maxWords`, `json`, `regex`). Pass or fail per case, never a score.
- **The runner goes through the gateway**, with the same masking, limits and routing as production. Eval traffic is tagged (`feature: eval:<dataset>`) and its cost lands in the ledger like any other.
- **The pass bar has three rules, all required:**
  1. **Floor: 90%.** The candidate passes at least 18 of 20 cases, however bad the current model is. A switch is not the moment to accept a broken task.
  2. **Drop: at most 5 points** below the current model on the same cases, so one case in twenty. Less would make the check flaky against a model that is a coin flip on one hard case; more would let a real regression through.
  3. **Every critical case passes.** The case that would embarrass you in front of a customer (here: promising a refund) is not averaged away.
- **Cost is reported, not weighed.** The bar answers "is it safe?"; the savings answer "is it worth it?". Mixing them ("5% worse but 75% cheaper") is a business decision that belongs to a person, not a formula.
- `pnpm eval:compare` exits 0 for a safe switch and 1 otherwise, so a routing change in CI can be gated on it.

Options we didn't take:

- **An LLM grader for every case.** Useful for qualities code can't check (tone), but it adds a model, a cost and its own drift. The checks here cover what support drafts must get right; an LLM-graded check can be added per case later, with humans spot-checking it first, as the blog suggests.
- **A single pass-rate threshold.** It misses regressions against a strong current model and lets one catastrophic case hide among nineteen good ones.

## Consequences

- With the fake models, the shipped dataset approves fake-large → fake-mid (both 100%, 75% cheaper) and refuses fake-large → fake-small (25%).
- Twenty cases is a smoke test, not a benchmark: a 5-point drop is one case. Tasks with high stakes should grow their dataset and tighten the bar (`--min-pass-rate`, `--max-drop`).
- Datasets age. When the product changes, the cases have to change with it, or the check guards yesterday's behaviour.
