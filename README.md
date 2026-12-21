# ai-spend-gateway

[![CI](https://github.com/O-Square/ai-spend-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/O-Square/ai-spend-gateway/actions/workflows/ci.yml)

An open-source LLM gateway for companies: one OpenAI-compatible endpoint in front of several AI providers that records what every call cost and who made it, keeps teams inside their budgets, sends simple work to smaller models and masks personal data before it leaves.

<!-- TODO: 20-second demo GIF -->

## Quick start

You need Docker, curl and bash.

```bash
git clone https://github.com/O-Square/ai-spend-gateway.git && cd ai-spend-gateway
docker compose up --build -d
scripts/smoke.sh
```

That starts Postgres and the gateway with two fake providers, so no provider key is needed, and checks it from the outside: auth, tags, routing, cost, streaming, masking, budgets and the report. Then send a tagged request yourself:

```bash
curl localhost:3000/v1/chat/completions \
  -H 'Authorization: Bearer sk-gw-demo-acme' \
  -H 'X-Gateway-Team: support' -H 'X-Gateway-Feature: reply-drafts' \
  -H 'Content-Type: application/json' \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Where is order 4471?"}]}' -i
```

The answer carries `X-Gateway-Model` (which model routing picked) and `X-Gateway-Cost-USD` (what the call cost). The month so far: `curl -H 'Authorization: Bearer sk-gw-demo-acme' 'localhost:3000/v1/reports/monthly?format=text'`.

No Docker? `cp .env.example .env && pnpm install && pnpm dev` runs the same gateway on an in-process Postgres (Node 26 and pnpm 12).

## Point an app at it

Any OpenAI SDK works. Change the base URL and the key, add the tags as default headers, and nothing else in the app changes ([examples/sample-app](examples/sample-app/index.mjs)):

```ts
const client = new OpenAI({
  baseURL: 'http://localhost:3000/v1',
  apiKey: 'sk-gw-demo-acme', // a gateway key; provider keys stay in the gateway
  defaultHeaders: { 'X-Gateway-Team': 'support', 'X-Gateway-Feature': 'reply-drafts' },
});
await client.chat.completions.create({ model: 'auto', messages });
```

## What's inside

| | | Read more |
| --- | --- | --- |
| **One endpoint, four providers** | `POST /v1/chat/completions` in OpenAI's format, streaming included. OpenAI, Azure OpenAI and Mistral are forwarded; Anthropic is translated to and from the Messages API. A fake provider serves the demo and every test. | [ADR 0003](docs/adr/0003-raw-http-adapters-instead-of-provider-sdks.md) |
| **Who made the call** | Gateway keys decide the tenant. Every call carries team, feature and customer tags, and untagged calls are refused. | [ADR 0002](docs/adr/0002-gateway-keys-per-tenant.md) |
| **A usage ledger** | One append-only row per request: tags, model, status, tokens, cost, latency. No prompt or answer text. | [ADR 0005](docs/adr/0005-an-append-only-usage-ledger.md) |
| **What it cost** | Prices in one dated file with a source per provider; cost per call in nano-dollars, with cached input and cache writes priced on their own. | [ADR 0006](docs/adr/0006-prices-in-one-dated-file-costs-in-nano-dollars.md) |
| **Budgets per team** | An alert at 80%, a cap at 100% that falls back to a cheaper model or refuses, a hard cap, and token limits per request. Parallel calls can't sneak past the cap. | [ADR 0007](docs/adr/0007-budgets-reserve-before-settle-after.md) |
| **Routing by task** | `model: "auto"` plus a task (simple, standard, hard) picks the model from the policy file. Moving a task to a cheaper model is a one-line change. | [ADR 0008](docs/adr/0008-routing-by-task-as-policy.md) |
| **Failing well** | Retries with jittered backoff, a retry budget per provider, a circuit breaker, and fallback to the next model. | [ADR 0009](docs/adr/0009-retries-a-retry-budget-and-a-breaker-per-provider.md) |
| **Personal data stays home** | Emails, phone numbers, IBANs and names become placeholders before a request leaves, and are restored in the answer, streams included. | [ADR 0010](docs/adr/0010-reversible-masking-in-the-gateway.md) |
| **The monthly report** | Spend per team against budget, cost per task, top models, caps and fallbacks, and the month recomputed with today's prices. JSON, CSV or text. | [docs/architecture.md](docs/architecture.md) |
| **A quality check before a switch** | Twenty real-looking cases through both models, and a pass bar that decides whether the cheaper one may take over. | [ADR 0011](docs/adr/0011-a-pass-bar-decides-model-switches.md) |

## How it fits together

```mermaid
flowchart LR
    app["Your apps<br/>(any OpenAI SDK)"] -- "gateway key + tags" --> gw["ai-spend-gateway"]
    gw -- "masked requests" --> providers["OpenAI · Anthropic<br/>Azure OpenAI · Mistral"]
    gw -- "ledger, budgets" --> pg[("Postgres")]
    gw -- "80% / 100% alerts" --> hook["Slack or Teams webhook"]
    finance["Finance"] -- "monthly report" --> gw
    policy["config/gateway.json<br/>config/prices.json"] -.-> gw
```

A request goes through auth, tags, routing, limits, masking and the budget check before any provider sees it, and always ends in one ledger row: [docs/architecture.md](docs/architecture.md) walks through it, with the file to read for each stage.

## The API

| Method | Path | What it does |
| --- | --- | --- |
| POST | `/v1/chat/completions` | OpenAI-compatible chat, streaming with `"stream": true` |
| GET | `/v1/budgets` | This month's spend against each of your budgets |
| GET | `/v1/reports/monthly?month=2026-12&format=json\|csv\|text` | The monthly report for your tenant |
| GET | `/health` | Liveness (public) |
| GET | `/health/ready` | Readiness with a database check and circuit breaker states (public) |

Request headers (`X-Gateway-Team`, `X-Gateway-Feature`, `X-Gateway-Customer`, `X-Gateway-Task`) and response headers (`X-Gateway-Model`, `X-Gateway-Cost-USD`, `X-Gateway-Downgraded-From`, `X-Gateway-Fallback`) are listed in [docs/configuration.md](docs/configuration.md#request-headers). Errors use OpenAI's format, so SDKs raise them as usual.

## Make it yours

Everything a finance lead or platform owner decides lives in [config/gateway.json](config/gateway.json): tenants and their keys, teams, budgets, limits, masking, the model catalog and the routing rules. Prices live in [config/prices.json](config/prices.json). [config/gateway.real-providers.example.json](config/gateway.real-providers.example.json) shows a setup with OpenAI, Anthropic, Mistral and Azure; set the provider keys in the environment and point `GATEWAY_CONFIG` at your copy. Every field: [docs/configuration.md](docs/configuration.md).

Before you move a task to a cheaper model, run the quality check against the running gateway. On the demo, the mid model passes and the small one doesn't:

```bash
pnpm install && pnpm build
pnpm eval:compare --current fake-large --candidate fake-mid    # SAFE TO SWITCH, 75% cheaper
pnpm eval:compare --current fake-large --candidate fake-small  # DO NOT SWITCH: 25% pass
```

With your own models and dataset: `--current claude-sonnet-5-5 --candidate gpt-6-luna --dataset evals/datasets/<task>.jsonl`. It exits non-zero when the cheaper model doesn't meet the bar, so CI can gate the change.

## Development

Needs Node 26 and pnpm 12.

```bash
cp .env.example .env
pnpm install && pnpm dev
```

| Command | What it does |
| --- | --- |
| `pnpm test` | Unit tests |
| `pnpm test:int` | The whole gateway over HTTP, with fake providers and in-process Postgres (no Docker) |
| `pnpm test:cov` | Both, with coverage |
| `pnpm lint && pnpm typecheck` | oxlint and the TypeScript compiler |
| `pnpm db:generate --name <what>` | A migration from changes to `src/db/schema.ts` |
| `pnpm report --tenant acme --month 2026-12` | The monthly report from the database |
| `pnpm eval:compare --current <model> --candidate <model>` | The quality check before a model switch |
| `node scripts/new-key.mjs` | A new gateway key and the hash for the config |
| `scripts/smoke.sh` | End-to-end check of a running gateway |

How the tests are built: [docs/testing.md](docs/testing.md).

## Before you ship it

The demo values are demo values. When you make it yours:

- [ ] Replace the demo tenant and its key (`sk-gw-demo-acme`) with your own keys from `scripts/new-key.mjs`.
- [ ] Remove the `fake` and `fake-backup` models from your catalog.
- [ ] Check every price in `config/prices.json` against your contracts (Azure prices depend on region and deployment type) and bump the version.
- [ ] Use a real Postgres with backups, not `pglite://`, and a database password that isn't `gateway`.
- [ ] Set `ALERT_WEBHOOK_URL` so budget alerts reach their owners.
- [ ] Decide on masking per tenant, and keep content logging off unless someone needs it and has agreed a retention period.
- [ ] Put the gateway behind TLS, and let only your apps reach it.

## Decisions

Every real choice has a short record in [docs/adr/](docs/adr/). What I learned building it, step by step: [LEARNINGS.md](LEARNINGS.md).

## Learn more

The blog series [Your company's AI bill has no owner](https://www.osquare.studio/blog/ai-spend-under-control) explains the problems this gateway solves, for the people who pay the bill:

1. [See it first](https://www.osquare.studio/blog/ai-spend-under-control/see-it-first): one view of every AI cost. Here: tags, the ledger and the monthly report.
2. [Spend less without slowing anyone down](https://www.osquare.studio/blog/ai-spend-under-control/spend-less): smaller models and a budget per team. Here: routing by task, budgets with an alert and a cap, token limits.
3. [Safe and good enough](https://www.osquare.studio/blog/ai-spend-under-control/safe-and-good-enough): which data may go where, and how to know answers stay good. Here: masking and the quality check before a model switch.

It builds on [nestjs-production-starter](https://github.com/O-Square/nestjs-production-starter) for its toolchain and tests.

## Credits

Built on [NestJS](https://nestjs.com), [Drizzle ORM](https://orm.drizzle.team), [node-postgres](https://node-postgres.com), [PGlite](https://pglite.dev), [zod](https://zod.dev) and [Vitest](https://vitest.dev). Prices from the providers' own pricing pages, linked in [config/prices.json](config/prices.json).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
