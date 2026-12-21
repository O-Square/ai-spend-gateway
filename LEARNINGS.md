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

- The cost of a call is known only after it, but the budget has to act before. The answer is two phases: reserve the worst case (estimated input plus the full output limit) before the call, swap it for the real cost after. That is also why the per-request output limit matters to budgets: without it the worst case is unbounded.
- First sketch was "read spent, compare, call, add cost". Two replicas reading at the same time both see 90% and both go. The fix is not a lock: one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` adds this call's reservation and returns the total with everyone else's in it. Decide on what the statement returned, never on what you read before it.
- The burst test makes it concrete: ten parallel calls, a budget that fits four worst cases, and at most four go through. Without reservations, all ten did.
- Alerts that fire "once" need the same trick. `UPDATE ... SET alerted_at = now() WHERE alerted_at IS NULL RETURNING` returns a row to exactly one caller.
- A 429 for "budget used up" gets retried by OpenAI's SDKs, which is pointless and noisy. They honour `x-should-retry: false`.
- Downgrading at the cap keeps work flowing, which is what the blog promises ("a cap is a decision, not a punishment"), but with no ceiling a loop on the cheap model is still unbounded. `hardCapAt` (120%) is where even that stops.
- My own test arithmetic was wrong once: I forgot the call after the cap runs on the *cheaper* model, so the same token count costs a quarter as much. The ledger showed it immediately, because it stores both the requested and the served model.
- Clamping the output limit has to keep the field the app used. OpenAI's newer models only accept `max_completion_tokens`, Mistral only knows `max_tokens`; the gateway sets the new name and the Mistral adapter renames it.
- The counters are a cache of the ledger, not a second source of truth. If they ever drift (a process died mid-call and left a reservation), they can be rebuilt from `usage_events`.

## Step 5: Routing by task type

- The routing rules fit in one pure function: request and config in, an ordered list of models out. No Nest, no database, eleven unit tests. Keeping policy out of the request path's plumbing is what makes it reviewable.
- "Policy as configuration" means the person who decides that ticket tagging runs on the small model changes one line in `config/gateway.json`. No app changes, no release.
- The app knows what it is asking for. I considered guessing the task from the prompt and dropped it: a cost decision in a black box, with a model call of its own.
- An explicitly named model is never overridden. An app that pins `fake-large` for a reason keeps it; routing only acts on `auto`.
- Routing returns a *list*, not a model. The first entry is the primary, the rest are the fallback chain, which step 6 needs anyway. One concept instead of two.
- The budget step's "downgrade" fit routing better than budgets. Budgets now only decide *whether* to downgrade; routing decides *to what*: the next task down for `auto` work (the blog's `pickModel`), `downgradeTo` for named models.
- `auto` is reserved: the config refuses a model called `auto`, so a catalog entry can't shadow routing.

## Step 6: Fallback, retries and a circuit breaker

- Started from "retry on error". Ended with three answers, decided per failure: *retry* (429, 5xx, timeouts, network), *go to the next model* (401, 403, 404: a retry gets the same answer) and *fail now* (400, 413, 422: every provider would reject the same request). The classifier is ten lines and most of the design.
- Full jitter (a random wait between zero and the exponential ceiling) matters more than the exponent. Without randomness, every client that failed together retries together.
- `Retry-After` is honoured, but only when it is short. A provider that says "come back in 30 seconds" should be skipped, not waited for.
- Retries are great for blips and terrible for outages. Three retries per request is four times the load on a provider that is already down. The retry budget is a token bucket (earn 0.2 per request, spend 1 per retry), so retries can never be more than 20% of the traffic.
- The circuit breaker's three states fit in one small class. The subtle part is half-open: exactly one trial call, everyone else keeps skipping until it answers. Without that, the first second after the cool-down sends the full load to a provider that may still be down.
- A 400 is a healthy provider. Counting "your request is too long" as a provider failure would open the breaker because of one bad client.
- Streams can only be retried before the first chunk. After that, a second provider would start the answer over in the middle of the first one.
- My fake provider reported "aborted" when our own timeout fired, so the timeout wasn't retried. The real adapters already told the two apart (`signal.reason` is a `TimeoutError` for timeouts); the fake now uses the same function. A fake that differs from the real thing in failure handling hides exactly the bugs this step is about.
- Most older tests assumed one failure is one failure. The shared test config sets `maxRetries: 0`, and the resilience tests turn retries back on.

## Step 7: Masking personal data

- Reversible beats redacted. `[REDACTED]` is safe and useless: the support agent gets a draft that says "Dear [REDACTED]". Numbered placeholders, consistent across the whole conversation, keep the meaning, and the mapping never leaves the gateway's memory.
- The IBAN checksum (move four characters to the end, letters to numbers, mod 97 equals 1) turns "looks like an IBAN" into "is an IBAN". It was the most satisfying ten lines of the step.
- Phone numbers are where patterns get honest. A bare run of digits is usually an order number, so the pattern needs a `+` or a leading 0 with separators. Even so, a product code with grouped digits got masked as a phone number. Over-masking costs a little answer quality; under-masking leaks. The test says so instead of hiding it.
- Names can't be found by pattern. "Paris" is a city and a person. Cue words (Dear, Hi, Frau, "my name is") catch the support-conversation cases; anything stricter needs a named-entity model. `[A-Z]` also missed "Özdemir": Unicode letter classes (`\p{Lu}`) fixed it.
- Streams split placeholders: "[PERS" in one chunk, "ON_1]" in the next. The restorer holds back a tail that could still become a placeholder and lets it go when the next chunk decides. The rule for "could still become one" has to be tight, or ordinary brackets get held back for the rest of the stream.
- Models change case: `[Email_1]`. Restore ignores case.
- Content logging stores the masked text. If a tenant opts in, personal data the masker caught still never lands in a table, and rows go after the retention period. The purge also deletes rows of tenants no longer in the config: nobody is entitled to them.
- The blog calls masking a second line of defence, like row-level security behind a tenant filter. Building it made that concrete: every limit above is a reason the data-class rules come first.

## Step 8: Monthly report

- Finance doesn't want a dashboard, it wants five numbers and the option to check them. The report is those sections: spend per team against its budget, cost per task (per feature, successful calls only), cost per task type, models ranked by cost, and how often caps, fallbacks and masking kicked in.
- Everything comes from the ledger, never from the budget counters. The counters exist to make one check per call cheap; the report can afford the `GROUP BY`, and it stays right even if a counter drifted.
- Cost per task counts successful calls only. Including refused calls (cost zero) made every feature look cheaper than it is.
- The report recomputes the month from the token counts with today's price table and shows the difference. When a provider changes prices mid-month, or an invoice disagrees, this is the number to look at. It is the reason step 3 stored tokens next to costs.
- Postgres returns `sum()` of a bigint as a numeric, which the drivers hand over as a string. `sql<number>\`coalesce(sum(...), 0)\`.mapWith(Number)` turns it back into a number, and the zero for empty months comes for free.
- My first seed data for the test tripped the budget: the second call's worst-case reservation (4,096 output tokens at $20/M) pushed a $0.10 budget past 100%, and it ran downgraded on the mid model. The report caught it immediately: support's spend was a quarter short. Correct behaviour, wrong test setup.
- One report, three formats: JSON for tools, CSV for the spreadsheet finance already has, plain text for an email. The CLI reads the database directly with the same config and price files, so the report works when the gateway itself is down.
- "Matches the providers' usage pages within 2%" can only be checked against real traffic. The ledger's per-model token totals are the numbers to hold next to each provider's usage page; `tokens_estimated` counts how many calls carry estimates.

## Step 9: Quality check before a model switch

- The newsletter line writes itself: "we moved a task to a smaller model and the bill dropped; here's the test that made it safe". The test is twenty cases and three rules.
- Choosing the pass bar was the real decision. A single threshold ("90% pass") misses a regression against a strong current model and hides one catastrophic case among nineteen good ones. So: a floor (90%), a tolerated drop against the current model (5 points, one case in twenty), and critical cases that must pass. All three, or no switch.
- Cost stays out of the rule. "5% worse but 75% cheaper" is a trade a person makes with the report in hand; the bar only says whether the switch is safe.
- Pass or fail per case is the blog's advice and it holds up: `missing "4471"` is a fact anyone can check, a score of 7/10 is a mood.
- The runner calls the gateway, not the provider. The eval then sees the same masking, limits and routing as production, and its cost is in the ledger under `feature: eval:support-replies`. Evals cost money too.
- The fake models answer in 12, 40 and unlimited words, and the dataset puts the order number past word 11 in most cases. That makes the check deterministic: large → mid is approved (100% both, 75% cheaper), large → small refused (25%). With real models the same cases mean what they say: does the draft repeat the order number and product, and does it avoid promising a refund.
- `pnpm eval:compare` exits non-zero when the switch is unsafe, so a pull request that changes `routing.tasks` can be gated on it in CI.
- I first computed "switch or not" by looking at the reason strings. Brittle; the flag now comes straight from "no rule failed".
