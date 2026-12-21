# Configuration

Two kinds of settings, kept apart on purpose:

- **Environment variables** for secrets and deployment details: provider keys, the database, ports. Validated at boot by [src/config/env.ts](../src/config/env.ts); see [.env.example](../.env.example).
- **The policy file** for decisions: who may call, which models exist, where each task goes, what each team may spend. JSON in [config/gateway.json](../config/gateway.json), validated at boot by [src/config/gateway-config.ts](../src/config/gateway-config.ts), reviewed in pull requests like code.

Prices are a third file, [config/prices.json](../config/prices.json), with its own date and sources ([ADR 0006](adr/0006-prices-in-one-dated-file-costs-in-nano-dollars.md)).

The gateway refuses to start when any of the three is invalid, when a model in the catalog has no price, or when a reference points nowhere (a routing entry, a `downgradeTo` or a fallback that isn't in the catalog). Unknown fields are refused too, so a typo can't silently switch a limit off.

A full example with OpenAI, Anthropic, Mistral and Azure is in [config/gateway.real-providers.example.json](../config/gateway.real-providers.example.json). Point `GATEWAY_CONFIG` at your copy.

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | required | `postgres://...`, or `pglite://memory` / `pglite://./.data` for local trials ([ADR 0012](adr/0012-pglite-for-local-trials.md)) |
| `DATABASE_POOL_MAX` | `10` | Connections per gateway process |
| `GATEWAY_CONFIG` | `config/gateway.json` | The policy file |
| `PRICES_FILE` | `config/prices.json` | The price table |
| `PORT` | `3000` | |
| `LOG_LEVEL` | `log` | `fatal`, `error`, `warn`, `log`, `debug`, `verbose` |
| `MAX_BODY_BYTES` | `5000000` | Largest request body |
| `PROVIDER_TIMEOUT_MS` | `60000` | Per attempt, until the provider answers |
| `ALERT_WEBHOOK_URL` | unset | Budget alerts as JSON with a `text` field (Slack and Teams incoming webhooks work) |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | unset, OpenAI | |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | unset, Anthropic | Messages API version `2026-10-21` |
| `MISTRAL_API_KEY`, `MISTRAL_BASE_URL` | unset, Mistral | |
| `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_BASE_URL` | unset | The v1 API: `https://<resource>.openai.azure.com/openai/v1` |

A provider without a key is not available. Models that need it answer 503, and the gateway logs a warning at boot.

## The policy file

### `tenants`

One entry per company (or business unit) whose apps call the gateway.

```json
"acme": {
  "apiKeySha256": ["3a63c8..."],
  "teams": ["support", "marketing", "ops"],
  "requiredTags": ["team", "feature"],
  "limits": { "maxOutputTokens": 2000, "maxInputTokens": 50000 },
  "masking": ["email", "phone", "iban", "person"],
  "contentLogging": { "enabled": false, "retentionDays": 30 },
  "budgets": [ ... ]
}
```

| Field | Default | |
| --- | --- | --- |
| `apiKeySha256` | required | SHA-256 of each gateway key. `node scripts/new-key.mjs` prints a key and its hash; the app gets the key, the config only the hash ([ADR 0002](adr/0002-gateway-keys-per-tenant.md)). |
| `teams` | any | The only accepted `X-Gateway-Team` values. Catches typos before they reach a report. |
| `requiredTags` | `["team", "feature"]` | Tags a request must send. A call nobody owns is refused. |
| `limits.maxOutputTokens` | `4096` | Requests asking for more are clamped; requests asking for nothing get this. |
| `limits.maxInputTokens` | `100000` | Estimated input above this is refused with 400. |
| `masking` | `[]` | Entities replaced with placeholders before a request leaves ([ADR 0010](adr/0010-reversible-masking-in-the-gateway.md)). |
| `contentLogging` | off, 30 days | When on, the masked prompt and answer are stored in `call_contents` and deleted after `retentionDays`. |
| `budgets` | `[]` | See below. |

### `budgets`

```json
{ "scope": { "team": "support" }, "monthlyUsd": 1500, "alertAt": 0.8,
  "onCap": "downgrade", "hardCapAt": 1.2, "owner": "head-of-support" }
```

| Field | Default | |
| --- | --- | --- |
| `scope` | required | `{ "team": "..." }` or `{ "feature": "..." }`. A call falls under every budget its tags match; the strictest decision wins. |
| `monthlyUsd` | required | Per calendar month, UTC. |
| `alertAt` | `0.8` | Share of the budget at which the owner is told, once a month. |
| `onCap` | `downgrade` | At 100%: `downgrade` (next cheaper model) or `reject` (429, with `x-should-retry: false`). |
| `hardCapAt` | `1.2` | With `downgrade`, where even cheaper work stops. |
| `owner` | none | Shown in alerts, the budget status and the report. |

How the check works (reserve the worst case before, settle the real cost after): [ADR 0007](adr/0007-budgets-reserve-before-settle-after.md).

### `models`

The model allowlist: an app can't call a model that isn't here.

```json
"support-bot-eu": {
  "provider": "azure",
  "upstreamModel": "support-bot-prod",
  "priceAs": "gpt-6.1-terra",
  "downgradeTo": "gpt-6-luna",
  "fallbacks": ["claude-sonnet-5-5"]
}
```

| Field | | |
| --- | --- | --- |
| `provider` | required | `openai`, `anthropic`, `azure`, `mistral`, or `fake` / `fake-backup` for tests and demos |
| `upstreamModel` | the key | The name the provider knows; your deployment name on Azure |
| `priceAs` | the upstream name | Which entry under the provider in `prices.json` applies |
| `downgradeTo` | none | The cheaper model at a budget cap, for apps that name this model |
| `fallbacks` | `[]` | Tried in order when this model fails, for apps that name this model |

`auto` is reserved for routing.

### `routing`

```json
"routing": {
  "defaultTask": "standard",
  "tasks": {
    "simple": ["gpt-6-luna", "claude-haiku-5-5"],
    "standard": ["claude-sonnet-5-5", "gpt-6.1-terra"],
    "hard": ["claude-opus-5-5", "gpt-6.2-sol"]
  },
  "taskByFeature": { "ticket-tags": "simple", "contract-review": "hard" }
}
```

For `model: "auto"`, the task comes from `X-Gateway-Task`, else `taskByFeature`, else `defaultTask`. The first model of the task's list is the primary; the rest are its fallbacks. At a budget cap, `auto` work moves one task down. Before changing a list, run the quality check (`pnpm eval:compare`). See [ADR 0008](adr/0008-routing-by-task-as-policy.md).

### `resilience`

```json
"resilience": {
  "maxRetries": 2, "baseDelayMs": 250, "maxDelayMs": 4000, "maxRetryAfterMs": 10000,
  "retryBudget": { "ratio": 0.2, "maxTokens": 10 },
  "breaker": { "failureThreshold": 5, "openMs": 30000 }
}
```

All optional; these are the defaults. See [ADR 0009](adr/0009-retries-a-retry-budget-and-a-breaker-per-provider.md).

## Request headers

| Header | |
| --- | --- |
| `Authorization: Bearer sk-gw-...` | The gateway key. Decides the tenant. |
| `X-Gateway-Team` | Who pays. Required by default. |
| `X-Gateway-Feature` | What it is for. Required by default. |
| `X-Gateway-Customer` | Which of your customers it was for (an id, never an email). |
| `X-Gateway-Task` | `simple`, `standard` or `hard`, for `model: "auto"`. |
| `X-Request-Id` | Kept as the request id when it is a sane identifier. |

## Response headers

| Header | |
| --- | --- |
| `X-Gateway-Request-Id` | The id of this call's ledger row |
| `X-Gateway-Model` | The catalog model that answered |
| `X-Gateway-Task` | The task routing used |
| `X-Gateway-Cost-USD` | What the call cost (not on streams: their headers leave before the tokens are counted) |
| `X-Gateway-Downgraded-From` | Set when a budget cap moved the call to a cheaper model |
| `X-Gateway-Fallback` | `true` when a model after the primary answered |
