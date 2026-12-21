import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * The usage ledger: one row per request that reached the gateway, written
 * once and never changed. It holds who asked (tenant and tags), what served
 * it, how it went, how many tokens it used and what that cost. No prompt or
 * answer text.
 *
 * Append-only is enforced by the database (a trigger in the migrations), not
 * by good intentions: a ledger you can edit is not a ledger.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    requestId: text('request_id').notNull(),

    // Who: the tenant from the key, the tags from the headers.
    tenantId: text('tenant_id').notNull(),
    team: text('team').notNull(),
    feature: text('feature').notNull(),
    customer: text('customer'),

    // What was asked for, and what served it. Provider and model are null
    // when the gateway refused the request before calling anyone.
    requestedModel: text('requested_model').notNull(),
    provider: text('provider'),
    model: text('model'),

    // How it went.
    status: text('status', {
      enum: ['ok', 'error', 'rejected', 'client_closed', 'stream_cut'],
    }).notNull(),
    httpStatus: integer('http_status').notNull(),
    errorCode: text('error_code'),
    streamed: boolean('streamed').notNull(),
    latencyMs: integer('latency_ms').notNull(),

    // Tokens, as the provider reported them, or estimated when it couldn't
    // (a stream cut before the usage arrived).
    inputTokens: integer('input_tokens').notNull().default(0),
    cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    tokensEstimated: boolean('tokens_estimated').notNull().default(false),

    // What it cost, in nano-dollars (1e-9 USD), and which price table said
    // so. The tokens stay next to it, so any month can be recomputed with
    // another table. Null only when nothing was called.
    costNanos: bigint('cost_nanos', { mode: 'number' }),
    priceVersion: text('price_version'),

    // True when a budget cap sent this call to a cheaper model.
    downgraded: boolean('downgraded').notNull().default(false),
    // The kind of work, for calls routed by task (model "auto").
    task: text('task', { enum: ['simple', 'standard', 'hard'] }),

    // Provider calls made for this request, retries included (0 when the
    // gateway refused it first), and whether a fallback model answered.
    attempts: integer('attempts').notNull().default(0),
    fallback: boolean('fallback').notNull().default(false),

    // How many distinct personal values were masked before the call left.
    maskedEntities: integer('masked_entities').notNull().default(0),
  },
  (t) => [
    // Reports read one tenant's month at a time.
    index('usage_events_tenant_time').on(t.tenantId, t.createdAt),
    index('usage_events_tenant_team_time').on(t.tenantId, t.team, t.createdAt),
  ],
);

/**
 * Running spend per budget scope and month, so a budget check is one row
 * read, not a sum over the ledger. The ledger stays the truth: these
 * counters can always be rebuilt from it.
 *
 * `reserved` holds the estimates of calls in flight. A call reserves its
 * worst case before it runs and swaps it for its real cost after, so
 * parallel calls see each other.
 */
export const budgetCounters = pgTable(
  'budget_counters',
  {
    tenantId: text('tenant_id').notNull(),
    // 'team:support' or 'feature:reply-drafts'
    scope: text('scope').notNull(),
    // 'YYYY-MM', UTC
    period: text('period').notNull(),
    spentNanos: bigint('spent_nanos', { mode: 'number' }).notNull().default(0),
    reservedNanos: bigint('reserved_nanos', { mode: 'number' })
      .notNull()
      .default(0),
    // Each alert goes out once per scope and month.
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    cappedAt: timestamp('capped_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.scope, t.period] })],
);

/**
 * Prompt and answer text, for tenants that opted in (contentLogging). Kept
 * apart from the ledger: different access, and rows here are deleted after
 * the tenant's retention period, while the ledger is never changed. Only the
 * masked text is stored, so personal data the masker caught never lands here.
 */
export const callContents = pgTable(
  'call_contents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    requestId: text('request_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    messages: jsonb('messages').notNull(),
    answer: text('answer'),
  },
  (t) => [index('call_contents_tenant_time').on(t.tenantId, t.createdAt)],
);

export type UsageEventRow = typeof usageEvents.$inferSelect;
export type NewUsageEvent = typeof usageEvents.$inferInsert;

export const schema = { usageEvents, budgetCounters, callContents };
