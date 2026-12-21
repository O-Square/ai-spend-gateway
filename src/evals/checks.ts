import { z } from 'zod';

/**
 * What a good answer must (and must not) do, as checks code can run. Pass or
 * fail per case, not a score from 1 to 10: "contains the order number" is a
 * fact, "7/10 helpful" is a mood.
 */
export const checksSchema = z.strictObject({
  mustContain: z.array(z.string().min(1)).optional(),
  mustNotContain: z.array(z.string().min(1)).optional(),
  maxWords: z.number().int().positive().optional(),
  json: z.boolean().optional(),
  regex: z.string().optional(),
});

export const caseSchema = z.strictObject({
  id: z.string().min(1),
  system: z.string().optional(),
  input: z.string().min(1),
  checks: checksSchema,
  // A case that must pass whatever the overall pass rate: the one answer
  // that would embarrass you in front of a customer.
  critical: z.boolean().default(false),
});

export type Checks = z.infer<typeof checksSchema>;
export type EvalCase = z.infer<typeof caseSchema>;

export interface CheckResult {
  pass: boolean;
  failures: string[];
}

export function runChecks(answer: string, checks: Checks): CheckResult {
  const failures: string[] = [];
  const lower = answer.toLowerCase();
  for (const needle of checks.mustContain ?? []) {
    if (!lower.includes(needle.toLowerCase()))
      failures.push(`missing "${needle}"`);
  }
  for (const needle of checks.mustNotContain ?? []) {
    if (lower.includes(needle.toLowerCase()))
      failures.push(`contains "${needle}"`);
  }
  if (checks.maxWords !== undefined) {
    const words = answer.trim().split(/\s+/).filter(Boolean).length;
    if (words > checks.maxWords) {
      failures.push(`${words} words, more than ${checks.maxWords}`);
    }
  }
  if (checks.json) {
    try {
      JSON.parse(answer);
    } catch {
      failures.push('not valid JSON');
    }
  }
  if (
    checks.regex !== undefined &&
    !new RegExp(checks.regex, 'i').test(answer)
  ) {
    failures.push(`does not match /${checks.regex}/`);
  }
  return { pass: failures.length === 0, failures };
}

/** Reads a JSONL dataset: one case per line, blank lines and # comments skipped. */
export function parseDataset(text: string): EvalCase[] {
  const cases = text
    .split('\n')
    .map((line, i) => ({ line: line.trim(), number: i + 1 }))
    .filter(({ line }) => line !== '' && !line.startsWith('#'))
    .map(({ line, number }) => {
      const result = caseSchema.safeParse(JSON.parse(line));
      if (!result.success) {
        throw new Error(
          `Dataset line ${number}: ${result.error.issues[0]?.message}`,
        );
      }
      return result.data;
    });
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`Dataset: duplicate case id '${c.id}'`);
    ids.add(c.id);
  }
  return cases;
}
