# Contributing

Thanks for your interest. The build plan and its status are in [docs/PLAN.md](docs/PLAN.md); how a request flows through the code is in [docs/architecture.md](docs/architecture.md). A change to a real decision (a limit, a default, a new dependency) comes with a short ADR in [docs/adr/](docs/adr/).

## Before you start

- For anything bigger than a typo, open an issue first so we can agree on the approach.
- Search existing issues and pull requests to avoid duplicates.

## Making a change

1. Fork the repo and create a branch from `main`.
2. Write or update tests before changing behavior. Tests use the fake provider, never a real one.
3. Make sure tests, lint and type checks pass: `pnpm test && pnpm test:int && pnpm lint && pnpm typecheck && pnpm format:check`. None of them needs Docker or a provider key ([docs/testing.md](docs/testing.md)).
4. Keep pull requests small: one change per pull request.
5. Never commit secrets or provider keys. Configuration comes from environment variables.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By taking part, you agree to follow it.
