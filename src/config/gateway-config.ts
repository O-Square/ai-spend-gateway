import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * The policy file. Everything a finance lead or platform owner may want to
 * change without a deploy of new code lives here: who may call, which models
 * exist, where each kind of task goes, and what each team may spend.
 * Secrets never do: provider keys come from the environment.
 */

// fake-backup is a second fake, so failover can be tested and demoed
// without keys.
const providerName = z.enum([
  'fake',
  'fake-backup',
  'openai',
  'anthropic',
  'azure',
  'mistral',
]);
export type ProviderName = z.infer<typeof providerName>;

const sha256Hex = z
  .string()
  .regex(
    /^[0-9a-f]{64}$/,
    'must be a lowercase hex SHA-256 (scripts/new-key.mjs)',
  );

const modelSchema = z.strictObject({
  provider: providerName,
  // The name the provider knows. Defaults to the catalog key. For Azure this
  // is your deployment name.
  upstreamModel: z.string().min(1).optional(),
  // Which price in config/prices.json applies, under this provider. Defaults
  // to the upstream name. Needed for Azure, whose deployment names are yours.
  priceAs: z.string().min(1).optional(),
  // The cheaper model a team falls back to at its budget cap. Absent on the
  // cheapest model of a family.
  downgradeTo: z.string().min(1).optional(),
  // Models to try, in order, when this one fails (step 6). Used when an app
  // names this model explicitly; `auto` calls use the task's list instead.
  fallbacks: z.array(z.string().min(1)).default([]),
});

export const TASKS = ['simple', 'standard', 'hard'] as const;
export type Task = (typeof TASKS)[number];

/**
 * Policy as configuration: which models serve which kind of work. An app
 * sends `model: "auto"` and says what kind of task it is; the gateway picks.
 * Moving "simple" work to a cheaper model is a one-line change here, not a
 * code change in every app.
 */
const routingSchema = z.strictObject({
  // Each task's models, best first. The first is the primary; the rest are
  // tried in order when it fails.
  tasks: z.strictObject({
    simple: z.array(z.string().min(1)).min(1),
    standard: z.array(z.string().min(1)).min(1),
    hard: z.array(z.string().min(1)).min(1),
  }),
  // The task for `auto` calls that don't send X-Gateway-Task.
  defaultTask: z.enum(TASKS).default('standard'),
  // A feature's usual task, so apps don't have to send the header.
  taskByFeature: z.record(z.string().min(1), z.enum(TASKS)).default({}),
});

const budgetSchema = z.strictObject({
  // Whose spend this budget limits: one team, or one feature.
  scope: z.union([
    z.strictObject({ team: z.string().min(1) }),
    z.strictObject({ feature: z.string().min(1) }),
  ]),
  // Per calendar month (UTC).
  monthlyUsd: z.number().positive(),
  // Tell the owner when spend crosses this share of the budget.
  alertAt: z.number().gt(0).lt(1).default(0.8),
  // At 100%: fall back to the cheaper model, or refuse until someone raises
  // the budget. A cap is a decision, not a punishment.
  onCap: z.enum(['downgrade', 'reject']).default('downgrade'),
  // With 'downgrade', work keeps flowing on cheaper models past 100%. This
  // is where even that stops, so a runaway loop has a bounded cost.
  hardCapAt: z.number().min(1).default(1.2),
  // Who to tell. Shown in alerts and in the budget status.
  owner: z.string().optional(),
});

const limitsSchema = z.strictObject({
  // Most output tokens one request may ask for. Requests asking for more
  // are clamped; requests asking for nothing get this as their limit.
  maxOutputTokens: z.number().int().positive().default(4_096),
  // Most (estimated) input tokens one request may send.
  maxInputTokens: z.number().int().positive().default(100_000),
});

const tenantSchema = z.strictObject({
  description: z.string().optional(),
  // SHA-256 of each API key this tenant's apps use. The keys themselves are
  // never stored: a leaked config file leaks nothing usable.
  apiKeySha256: z.array(sha256Hex).min(1),
  // Tags every request must carry (X-Gateway-Team, X-Gateway-Feature...).
  requiredTags: z
    .array(z.enum(['team', 'feature', 'customer']))
    .default(['team', 'feature']),
  // If set, the only teams accepted. Catches "suport" before it reaches a report.
  teams: z.array(z.string().min(1)).min(1).optional(),
  budgets: z.array(budgetSchema).default([]),
  // Per-request token limits: one runaway call has a bounded cost.
  // Personal data replaced with placeholders before a request leaves, and
  // restored in the answer. A second line of defence behind the rules on
  // which data may go to which tool.
  masking: z.array(z.enum(['email', 'phone', 'iban', 'person'])).default([]),
  // Off by default: no prompt or answer text is stored. When on, only the
  // masked text is kept, and only for retentionDays.
  contentLogging: z
    .strictObject({
      enabled: z.boolean().default(false),
      retentionDays: z.number().int().min(1).max(365).default(30),
    })
    .default({ enabled: false, retentionDays: 30 }),
  limits: limitsSchema.default({
    maxOutputTokens: 4_096,
    maxInputTokens: 100_000,
  }),
});

/**
 * How the gateway behaves when a provider has trouble (step 6). Limits in
 * the policy file, not in a prompt and not scattered through code.
 */
const resilienceSchema = z.strictObject({
  // Retries per candidate after its first attempt, before the next candidate.
  maxRetries: z.number().int().min(0).max(5).default(2),
  baseDelayMs: z.number().int().min(0).default(250),
  maxDelayMs: z.number().int().min(0).default(4_000),
  // A Retry-After longer than this means "ask the next provider instead".
  maxRetryAfterMs: z.number().int().min(0).default(10_000),
  retryBudget: z
    .strictObject({
      // Retries may add at most this share of traffic per provider.
      ratio: z.number().min(0).max(1).default(0.2),
      maxTokens: z.number().min(0).default(10),
    })
    .default({ ratio: 0.2, maxTokens: 10 }),
  breaker: z
    .strictObject({
      failureThreshold: z.number().int().min(1).default(5),
      openMs: z.number().int().min(1).default(30_000),
    })
    .default({ failureThreshold: 5, openMs: 30_000 }),
});

const RESILIENCE_DEFAULTS = resilienceSchema.parse({});

export const gatewayConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  tenants: z.record(z.string().regex(/^[a-z0-9-]{1,40}$/), tenantSchema),
  // The model allowlist. A model that is not here can't be called, whatever
  // the app asks for.
  models: z.record(z.string().min(1), modelSchema),
  routing: routingSchema.optional(),
  resilience: resilienceSchema.default(RESILIENCE_DEFAULTS),
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;
export type TenantConfig = GatewayConfig['tenants'][string];
export type ModelConfig = GatewayConfig['models'][string];
export type BudgetConfig = TenantConfig['budgets'][number];
export type RoutingConfig = z.infer<typeof routingSchema>;
export type ResilienceConfig = z.infer<typeof resilienceSchema>;

export class InvalidGatewayConfigError extends Error {
  override name = 'InvalidGatewayConfigError';
}

/** Validates a parsed config object, including references between sections. */
export function parseGatewayConfig(raw: unknown): GatewayConfig {
  const result = gatewayConfigSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map(
        (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`,
      )
      .join('\n');
    throw new InvalidGatewayConfigError(`Invalid gateway config:\n${problems}`);
  }
  const config = result.data;
  const problems = crossCheck(config);
  if (problems.length > 0) {
    throw new InvalidGatewayConfigError(
      `Invalid gateway config:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
  }
  return config;
}

function crossCheck(config: GatewayConfig): string[] {
  const problems: string[] = [];
  const known = (model: string) => model in config.models;
  if (known('auto')) {
    problems.push("models.auto: 'auto' is reserved for routing by task");
  }
  for (const [name, model] of Object.entries(config.models)) {
    if (model.downgradeTo && !known(model.downgradeTo)) {
      problems.push(
        `models.${name}.downgradeTo: '${model.downgradeTo}' is not in the catalog`,
      );
    }
    for (const fallback of model.fallbacks) {
      if (!known(fallback)) {
        problems.push(
          `models.${name}.fallbacks: '${fallback}' is not in the catalog`,
        );
      }
    }
  }
  for (const [task, models] of Object.entries(config.routing?.tasks ?? {})) {
    for (const model of models) {
      if (!known(model)) {
        problems.push(
          `routing.tasks.${task}: '${model}' is not in the catalog`,
        );
      }
    }
  }
  for (const [tenant, { budgets, teams }] of Object.entries(config.tenants)) {
    const scopes = new Set<string>();
    for (const [i, budget] of budgets.entries()) {
      const key = JSON.stringify(budget.scope);
      if (scopes.has(key))
        problems.push(
          `tenants.${tenant}.budgets.${i}: a second budget for ${key}`,
        );
      scopes.add(key);
      if (
        'team' in budget.scope &&
        teams &&
        !teams.includes(budget.scope.team)
      ) {
        problems.push(
          `tenants.${tenant}.budgets.${i}: team '${budget.scope.team}' is not in teams`,
        );
      }
    }
  }
  const seen = new Map<string, string>();
  for (const [tenant, { apiKeySha256 }] of Object.entries(config.tenants)) {
    for (const hash of apiKeySha256) {
      const other = seen.get(hash);
      if (other)
        problems.push(`tenants.${tenant}: shares an API key with ${other}`);
      seen.set(hash, tenant);
    }
  }
  return problems;
}

export function loadGatewayConfig(path: string): GatewayConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new InvalidGatewayConfigError(
      `Cannot read gateway config at ${path}: ${(error as Error).message}`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new InvalidGatewayConfigError(
      `Gateway config at ${path} is not valid JSON: ${(error as Error).message}`,
    );
  }
  return parseGatewayConfig(json);
}
