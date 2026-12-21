import { NANOS_PER_USD } from '../pricing/cost.js';
import { type EvalCase, runChecks } from './checks.js';
import type { ModelRun } from './decide.js';

/** A model's run: what decideSwitch needs, plus the answers and failures. */
export interface EvalRun extends ModelRun {
  results: CaseResult[];
}

export interface RunOptions {
  /** The gateway, e.g. http://localhost:3000 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Eval traffic is tagged like any other, so its cost shows in the report. */
  team: string;
  feature: string;
  concurrency?: number;
  fetch?: typeof fetch;
}

export interface CaseResult {
  id: string;
  pass: boolean;
  critical: boolean;
  failures: string[];
  answer: string;
  costNanos: number;
}

/**
 * Runs every case through the gateway with one model. The gateway, not the
 * provider directly: the eval then uses the same masking, limits and
 * routing as production, and what it cost is in the ledger.
 */
export async function runEval(
  cases: EvalCase[],
  options: RunOptions,
): Promise<EvalRun> {
  const fetchFn = options.fetch ?? fetch;
  const results: CaseResult[] = [];
  let next = 0;

  const worker = async () => {
    while (next < cases.length) {
      const index = next++;
      const c = cases[index]!;
      const res = await fetchFn(
        `${options.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'content-type': 'application/json',
            'x-gateway-team': options.team,
            'x-gateway-feature': options.feature,
            'x-request-id': `eval-${options.model}-${c.id}`,
          },
          body: JSON.stringify({
            model: options.model,
            messages: [
              ...(c.system ? [{ role: 'system', content: c.system }] : []),
              { role: 'user', content: c.input },
            ],
          }),
        },
      );
      if (!res.ok) {
        // A refused or failed call is a failed case, not a crashed eval.
        results[index] = {
          id: c.id,
          pass: false,
          critical: c.critical,
          failures: [`gateway answered ${res.status}`],
          answer: '',
          costNanos: 0,
        };
        continue;
      }
      const body = (await res.json()) as {
        choices: Array<{ message: { content: string | null } }>;
      };
      const answer = body.choices[0]?.message.content ?? '';
      const { pass, failures } = runChecks(answer, c.checks);
      const costUsd = Number(res.headers.get('x-gateway-cost-usd') ?? 0);
      results[index] = {
        id: c.id,
        pass,
        critical: c.critical,
        failures,
        answer,
        costNanos: Math.round(costUsd * NANOS_PER_USD),
      };
    }
  };

  await Promise.all(Array.from({ length: options.concurrency ?? 4 }, worker));
  return { model: options.model, results };
}
