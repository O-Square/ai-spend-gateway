# Contributing

Thanks for your interest. This project is in early development and follows the plan in [docs/PLAN.md](docs/PLAN.md), so start there.

## Before you start

- For anything bigger than a typo, open an issue first so we can agree on the approach.
- Search existing issues and pull requests to avoid duplicates.

## Making a change

1. Fork the repo and create a branch from `main`.
2. Write or update tests before changing behavior. Tests use the fake provider, never a real one.
3. Make sure tests, lint and type checks pass.
4. Keep pull requests small: one change per pull request.
5. Never commit secrets or provider keys. Configuration comes from environment variables.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By taking part, you agree to follow it.
