# ai-spend-gateway

## What this is
An open-source LLM gateway that tracks cost per team, feature and customer, enforces budgets and routes calls to the right model, for companies running several AI features or tools.

## Stack
TypeScript, Node (current LTS), NestJS, Postgres (usage ledger and budgets), Docker. OpenAI-compatible HTTP API. Vitest for tests.

## Commands
Not set up yet: they arrive with the first code.
- Install: `pnpm install`
- Dev: `pnpm dev`
- Test: `pnpm test`
- Lint and types: `pnpm lint && pnpm typecheck`

## Rules
- Write or update tests before changing behavior.
- Ask before adding any new dependency.
- Never commit secrets; provider keys come from environment variables only.
- I am learning: explain non-obvious choices and leave the core logic of each step to me.
- Tests never call a real provider: they use the fake provider.
- Every limit lives in code (budgets, token caps, retry budgets). A prompt is never a limit.
- Prices live in one versioned config file with a date, never inline in code.
- No prompt or answer text is stored by default. Logging content is opt-in per tenant.

## Plan
The current step is in docs/PLAN.md. Work only on that step.
