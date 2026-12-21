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
});

export const gatewayConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  tenants: z.record(z.string().regex(/^[a-z0-9-]{1,40}$/), tenantSchema),
  // The model allowlist. A model that is not here can't be called, whatever
  // the app asks for.
  models: z.record(z.string().min(1), modelSchema),
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;
export type TenantConfig = GatewayConfig['tenants'][string];
export type ModelConfig = GatewayConfig['models'][string];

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
