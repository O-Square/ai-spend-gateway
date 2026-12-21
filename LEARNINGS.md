# Learnings: ai-spend-gateway

A few lines per step: what you expected, what actually happened, what you would explain to someone else. It becomes the first draft of the blog post, so learning and content come from the same notes.

## Step 1: OpenAI-compatible pass-through

- Expected the hard part to be the proxying. It was knowing when a stream is over. Before the first byte, an error is a normal HTTP status. After it, the status is already 200: the error goes in-band as a last `data:` event, and the missing `[DONE]` is how a client tells the answer is incomplete. A provider stream that ends without `[DONE]` (or Anthropic's `message_stop`) is a cut stream, however clean the socket close looked.
- Listen for the client hanging up on the *response*, not the request. `req.on('close')` fires as soon as the body has been read, so it would cancel every call immediately. `res.on('close')` with `!res.writableFinished` is the real "client left" signal, and it aborts the provider call: a long answer nobody reads is still billed.
- Backpressure is one line people skip: when `res.write()` returns false, wait for `drain`. Without it, a slow client makes the gateway buffer the whole answer in memory.
- Providers count tokens differently. OpenAI puts cached tokens *inside* `prompt_tokens`; Anthropic reports `input_tokens` as the uncached remainder with cache reads and cache writes beside it (and writes cost 1.25x input). Each adapter converts once into one `Usage` shape, and nothing downstream cares which provider it was.
- OpenAI and Azure only send token counts in a stream when asked (`stream_options.include_usage`). The gateway always asks, and forwards the usage chunk only if the app asked for it.
- Anthropic's API version `2026-10-21` rejects `temperature`, `top_p` and `top_k`. A pass-through that forwards them blindly breaks the day you route a task to Claude, so the adapter drops them.
- No provider SDKs: they retry twice on their own, which would hide failures from the retry budget and circuit breaker of step 6, and they reshape fields the gateway must forward untouched (ADR 0003).
- Nest's default JSON body limit is 100 kB. A long conversation is bigger.
- When a Nest module fails to initialize, Nest calls `process.abort()`. Under Vitest that shows up as a worker dying with SIGABRT and no message. `abortOnError: false` in the test app brings the real error back.

## Step 2: Tags and the usage ledger

- Tags travel as headers (`X-Gateway-Team`, `X-Gateway-Feature`, `X-Gateway-Customer`), not body fields. The body stays exactly what the provider expects, and every OpenAI SDK can set them as default headers, so the app change is still just configuration.
- A required tag is the cheapest control in the whole gateway: a call without a team is refused before it costs anything. That is the "bill with no owner" problem solved at the door.
- The tag format (short identifiers, no spaces, no `@`) doubles as a privacy rule: `customer: jane@example.com` is rejected instead of landing in the ledger.
- Append-only is a database rule, not a code convention. A row trigger blocks `UPDATE` and `DELETE`; `TRUNCATE` needs a separate statement-level trigger, which is easy to forget. The test runs the forbidden statements as the gateway's own connection.
- Rejected calls get a ledger row too (status `rejected`, no provider). "How often did teams hit a cap?" is a question finance asks, and the answer can only come from the ledger.
- The row is written after the answer is sent. If the write fails, failing the request wouldn't unspend the tokens; the error is logged with the full row instead.
- A stream cut before the provider reported usage still cost something. The ledger stores an estimate (about four characters per token) and flags it with `tokens_estimated`, rather than a zero that would quietly under-report.
- Drizzle wraps driver errors. My first ledger failure logged an empty message: the Postgres error was in `error.cause` (here, ECONNREFUSED: the test had not handed the app its database). The ledger now logs the root cause.
- PGlite (Postgres in WebAssembly) makes integration tests need no Docker at all. It is one connection, so it can't show races between connections; step 4 has to rely on single atomic statements for that reason.

## Step 3: Prices and cost per call

- A price "per million tokens in dollars" is the same number as "per token in micro-dollars". So price × 1,000 is nano-dollars per token, and the whole cost function is four multiplications and one `Math.round`.
- Expected micro-dollars to be precise enough. They aren't: 37 tokens in and 12 out on a $0.10/$0.50 model is 9.7 µ$, and rounding every such call is a few percent off on the cheap calls routing will send most traffic to. Nano-dollars in a `bigint` keep the error under half a nano-dollar per call and still hold millions of dollars.
- Round once, at the end. Rounding each token kind separately adds the errors up; a test pins it (3 tokens at $0.0375/M is 113 nanos, not 114).
- Four token kinds, four rates. Cache reads are a tenth of the input price or less; Anthropic's cache *writes* cost 1.25× input. A cost function that only knows "input" and "output" over-bills cached traffic and under-bills cache writes.
- The ledger keeps the tokens *and* the cost *and* the price version. The cost is what the gateway believed that day; the tokens let you recompute the month when the invoice disagrees.
- Refusing to boot with an unpriced model felt strict until I wrote the budget step on paper: a model with no price is spend the budget can't see.
- Azure deployment names are yours ("support-bot-prod"), so the catalog says which price applies with `priceAs`.
- Prices change: the file carries a version and a `checked` date per provider, and the prices in it are the ones the providers' pages listed that day.

## Step 4: Budgets per team

## Step 5: Routing by task type

## Step 6: Fallback, retries and a circuit breaker

## Step 7: Masking personal data

## Step 8: Monthly report

## Step 9: Quality check before a model switch
