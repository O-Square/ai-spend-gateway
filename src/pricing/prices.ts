import { readFileSync } from 'node:fs';
import { z } from 'zod';

const usdPerMillion = z.number().nonnegative();

const modelPriceSchema = z.strictObject({
  input: usdPerMillion,
  /** Defaults to `input`: a provider without a cache discount. */
  cachedInput: usdPerMillion.optional(),
  /** Defaults to `input`. Anthropic charges more to write the cache. */
  cacheWrite: usdPerMillion.optional(),
  output: usdPerMillion,
});

const date = z.iso.date();

/**
 * The price table: one dated file, one source link per provider. Prices are
 * never written in code. When a provider changes its prices, this file
 * changes, and its version with it.
 */
export const priceTableSchema = z.strictObject({
  version: date,
  currency: z.literal('USD'),
  unit: z.literal('USD per 1 million tokens'),
  notes: z.string().optional(),
  providers: z.record(
    z.string(),
    z.strictObject({
      source: z.string().min(1),
      checked: date,
      note: z.string().optional(),
      models: z.record(z.string(), modelPriceSchema),
    }),
  ),
});

export type PriceTable = z.infer<typeof priceTableSchema>;
export type ModelPrice = z.infer<typeof modelPriceSchema>;

export class InvalidPriceTableError extends Error {
  override name = 'InvalidPriceTableError';
}

export function parsePriceTable(raw: unknown): PriceTable {
  const result = priceTableSchema.safeParse(raw);
  if (result.success) return result.data;
  const problems = result.error.issues
    .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
    .join('\n');
  throw new InvalidPriceTableError(`Invalid price table:\n${problems}`);
}

export function loadPriceTable(path: string): PriceTable {
  try {
    return parsePriceTable(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if (error instanceof InvalidPriceTableError) throw error;
    throw new InvalidPriceTableError(
      `Cannot read price table at ${path}: ${(error as Error).message}`,
    );
  }
}
