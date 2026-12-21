import { z } from 'zod';

// Docker Compose passes unset variables as empty strings: treat those as unset.
const optionalUrl = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.url().optional(),
);

const optionalSecret = z
  .string()
  .optional()
  .transform((value) => (value === '' ? undefined : value));

/**
 * Every environment variable the gateway reads, validated once at boot.
 * Provider keys live here and only here: never in the config file, never in
 * a request. A provider without a key is simply not available.
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'log', 'debug', 'verbose'])
    .default('log'),

  // postgres://... in production. pglite://memory (or pglite://./.data) runs
  // Postgres inside the gateway process, for trying it without Docker.
  DATABASE_URL: z
    .string({ error: 'is required' })
    .regex(/^(postgres(ql)?:\/\/.+|pglite:\/\/.*)$/, {
      error: 'must be a postgres:// URL, or pglite://memory for local trials',
    }),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  // The policy file: tenants, models, routing, budgets. See docs/configuration.md.
  GATEWAY_CONFIG: z.string().min(1).default('config/gateway.json'),
  // The dated price table (docs/pricing.md).
  PRICES_FILE: z.string().min(1).default('config/prices.json'),
  // Largest request body accepted. Chat requests carry whole conversations,
  // so the framework default (100 kB) is too small.
  MAX_BODY_BYTES: z.coerce.number().int().min(1_024).default(5_000_000),
  // How long one attempt at a provider may take before it counts as failed.
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).default(60_000),

  // Budget alerts are POSTed here as JSON with a `text` field (Slack- and
  // Teams-compatible). Unset: alerts only go to the log.
  ALERT_WEBHOOK_URL: optionalUrl,

  OPENAI_API_KEY: optionalSecret,
  OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
  ANTHROPIC_API_KEY: optionalSecret,
  ANTHROPIC_BASE_URL: z.url().default('https://api.anthropic.com/v1'),
  // Azure OpenAI's v1 API: https://<resource>.openai.azure.com/openai/v1
  AZURE_OPENAI_API_KEY: optionalSecret,
  AZURE_OPENAI_BASE_URL: optionalUrl,
  MISTRAL_API_KEY: optionalSecret,
  MISTRAL_BASE_URL: z.url().default('https://api.mistral.ai/v1'),
});

export type Env = z.infer<typeof envSchema>;

export class InvalidEnvError extends Error {
  override name = 'InvalidEnvError';
}

/**
 * Parses raw environment variables into a typed config object. The error
 * names every bad variable, never its value, so a crash log can't leak a key.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(raw);
  if (result.success) return result.data;
  const problems = result.error.issues
    .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  throw new InvalidEnvError(`Invalid environment configuration:\n${problems}`);
}
