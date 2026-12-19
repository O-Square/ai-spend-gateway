# ai-spend-gateway

An open-source LLM gateway for companies: one endpoint in front of several AI providers that shows what every call cost, who made it, and keeps teams inside their budgets.

> **Work in progress.** There is nothing to run yet. The build plan is in [docs/PLAN.md](docs/PLAN.md).

<!-- TODO(human): 20-second demo GIF -->

## What's planned

- An OpenAI-compatible endpoint, so existing apps only change their base URL
- Providers behind it: OpenAI, Anthropic, Azure OpenAI, Mistral, and a fake provider for tests
- Tags on every call (team, feature, customer) and a usage ledger with tokens, cost and latency
- Budgets per team with an alert at 80% and a cap at 100%, plus a token limit per request
- Routing by task type, so simple work runs on smaller models, and fallback when a provider fails
- Retries with backoff, a retry budget and a circuit breaker
- Masking of personal data (emails, phone numbers, IBANs) before a request leaves your systems
- A monthly report: spend per team, cost per task and the budget status

## Quick start

Coming soon: three commands from clone to a first tagged request and its cost.

## Learn more

The blog series [Your company's AI bill has no owner](https://www.osquare.studio/blog/ai-spend-under-control) explains the problems this gateway solves. Links to the video and newsletter will be added at launch.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
