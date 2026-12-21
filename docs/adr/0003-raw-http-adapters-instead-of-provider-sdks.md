# 0003. Raw HTTP adapters instead of provider SDKs

Date: 2026-12-21
Status: accepted

## Context

The gateway sits between apps and four providers. Apps send OpenAI's wire format; the gateway forwards it (OpenAI, Azure OpenAI, Mistral) or translates it (Anthropic). Steps 6 and later add retries, a retry budget and a circuit breaker, which need to see every failed attempt.

## Decision

Each provider is a small adapter over `fetch` that implements one interface (`ChatProvider`): `complete()` and `stream()`, with token counts normalized to one `Usage` shape. OpenAI, Azure and Mistral share one adapter (`OpenAICompatibleProvider`) because they share a format; Anthropic gets a translator to and from the Messages API (version `2026-10-21`).

For an app that calls one provider directly, the official SDK is the right choice. A gateway is different:

- **It forwards a wire format.** An SDK parses into typed objects and serializes back, dropping or reshaping fields it doesn't know. The gateway must pass unknown fields through untouched.
- **SDKs retry on their own.** The OpenAI and Anthropic SDKs retry twice by default. Hidden retries would make the retry budget and the circuit breaker blind, and double-count latency.
- **Four SDKs, four dependency trees** for what is one POST and one SSE parser.

## Consequences

- Adapters are unit-tested against a scripted `fetch`, with recorded response shapes, never a real provider.
- Provider API changes don't arrive through SDK updates: watch the providers' changelogs. The Anthropic version is pinned in `ANTHROPIC_VERSION`.
- The Anthropic adapter is text-only in v1. Tool calls and images through it answer 400 instead of being half-translated.
- API version `2026-10-21` rejects `temperature`, `top_p` and `top_k`, so the adapter drops them. An app that relies on them should route that task to another provider.
