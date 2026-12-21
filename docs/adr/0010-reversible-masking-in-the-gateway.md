# 0010. Reversible masking in the gateway, as a second line of defence

Date: 2026-12-21
Status: accepted

## Context

Support conversations carry names, email addresses, phone numbers and bank details. The first line of defence is a rule about which data may go to which tool (part 3 of the blog series). Rules get broken by accident, though, and one place every call passes through is the cheapest place to catch the common cases.

## Decision

- Per tenant, `masking` lists the entities to replace: `email`, `phone`, `iban`, `person`.
- Before a request leaves, each value becomes a numbered placeholder (`[EMAIL_1]`). The same value gets the same placeholder across all messages, so the model can still reason about "the same customer". The mapping lives in memory for the length of the request only.
- The answer has placeholders swapped back (case-insensitively, since models sometimes write `[Email_1]`). Streamed answers go through a restorer that holds back a possible half placeholder until the next chunk settles it.
- Detection is by pattern: emails; international and separator-formatted national phone numbers (bare digit runs are left alone, as they are usually order numbers); IBANs **validated by their mod-97 checksum**; names only after a cue (salutations, titles, "my name is").
- The ledger counts masked values per call. Content logging, when a tenant opts in, stores only the masked text and deletes it after `retentionDays`.

Options we didn't take:

- **Irreversible redaction** (`[REDACTED]`). Safer, but the app gets an answer about "[REDACTED]" and the support agent has to fill it in by hand.
- **A named-entity recognition model** for names. Better recall, at the cost of a model call or a heavy dependency per request. The detector interface leaves room for one.

## Consequences

- Patterns miss things: a name without a cue, an IBAN with odd spacing, personal data inside an image or a PDF. Masking reduces exposure; it doesn't make sending personal data to an unapproved tool acceptable.
- Patterns also over-match: a product code whose digit groups look like a phone number is masked. That costs a little answer quality and leaks nothing.
- The model sees placeholders, so answers that depend on the value itself ("is this email address from a company domain?") get worse. Tenants that need those turn the entity off.
