# 0002. Gateway keys per tenant, stored as hashes in the policy file

Date: 2026-12-21
Status: accepted

## Context

Apps must reach the gateway without changing more than their base URL and key. Every OpenAI SDK sends `Authorization: Bearer <key>`. The gateway also has to know which company (tenant) a call belongs to before anything else: budgets, reports and data rules all hang off the tenant. Provider keys must never leave the gateway.

## Decision

Each tenant gets one or more gateway keys (`sk-gw-...`, from `scripts/new-key.mjs`). The app uses one as its "OpenAI key". The policy file (`config/gateway.json`) stores only the SHA-256 of each key; the guard hashes the incoming key and looks it up. The tenant comes from the key, never from a header or body field.

Options we didn't take:

- **OAuth / OIDC tokens** (as in nestjs-production-starter). Right for users; heavy for server-to-server calls from scripts and existing apps, which would all need a token client.
- **Keys in a database table.** Useful once there is a UI to issue keys. Until then a reviewed file is simpler and every change shows up in a pull request.
- **A slow password hash (bcrypt, argon2).** Those protect low-entropy passwords. Gateway keys are 192 random bits; SHA-256 is enough and keeps the lookup to a map access.

## Consequences

- A leaked config file leaks no usable key.
- Rotating a key: add the new hash, deploy, move the app, remove the old hash.
- Keys can't be issued at runtime. When that's needed, move them to a table and keep the same hashing.
