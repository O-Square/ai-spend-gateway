// The quality check before a model switch: run a dataset through the gateway
// with the current model and a cheaper candidate, and let the pass bar decide.
//
//   pnpm eval:compare --current fake-large --candidate fake-mid \
//     [--dataset evals/datasets/support-replies.jsonl] \
//     [--base-url http://localhost:3000] [--key sk-gw-...] \
//     [--min-pass-rate 0.9] [--max-drop 0.05] [--team ops] [--json]
//
// Exits 0 when the switch is safe, 1 when it is not, so CI can gate a
// routing change on it.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDataset } from '../evals/checks.js';
import { DEFAULT_PASS_BAR, decideSwitch } from '../evals/decide.js';
import { runEval } from '../evals/runner.js';
import { formatUsd } from '../pricing/cost.js';
import { table } from '../reports/format.js';

const { values } = parseArgs({
  options: {
    current: { type: 'string' },
    candidate: { type: 'string' },
    dataset: {
      type: 'string',
      default: 'evals/datasets/support-replies.jsonl',
    },
    'base-url': {
      type: 'string',
      default: process.env.GATEWAY_URL ?? 'http://localhost:3000',
    },
    key: {
      type: 'string',
      default: process.env.GATEWAY_KEY ?? 'sk-gw-demo-acme',
    },
    team: { type: 'string', default: 'ops' },
    'min-pass-rate': {
      type: 'string',
      default: String(DEFAULT_PASS_BAR.minPassRate),
    },
    'max-drop': { type: 'string', default: String(DEFAULT_PASS_BAR.maxDrop) },
    json: { type: 'boolean', default: false },
  },
});

if (!values.current || !values.candidate) {
  process.stderr.write(
    'Usage: pnpm eval:compare --current <model> --candidate <model>\n',
  );
  process.exit(2);
}

const cases = parseDataset(readFileSync(values.dataset, 'utf8'));
const feature = `eval:${basename(values.dataset, '.jsonl')}`;
const common = {
  baseUrl: values['base-url'],
  apiKey: values.key,
  team: values.team,
  feature,
};
const [current, candidate] = [
  await runEval(cases, { ...common, model: values.current }),
  await runEval(cases, { ...common, model: values.candidate }),
];
const decision = decideSwitch(current, candidate, {
  minPassRate: Number(values['min-pass-rate']),
  maxDrop: Number(values['max-drop']),
});

if (values.json) {
  process.stdout.write(
    JSON.stringify({ decision, current, candidate }, null, 2) + '\n',
  );
} else {
  const rows = cases.map((c, i) => ({
    case: c.critical ? `${c.id} (critical)` : c.id,
    [current.model]: current.results[i]!.pass ? 'pass' : 'FAIL',
    [candidate.model]: candidate.results[i]!.pass ? 'pass' : 'FAIL',
    why: candidate.results[i]!.failures.join('; '),
  }));
  const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;
  process.stdout.write(
    [
      `Quality check: ${current.model} -> ${candidate.model} on ${cases.length} cases (${values.dataset})`,
      '',
      table(rows, 'Cases'),
      `${current.model}: ${pct(decision.current.passRate)} pass, $${formatUsd(decision.current.costNanos)} for the run`,
      `${candidate.model}: ${pct(decision.candidate.passRate)} pass, $${formatUsd(decision.candidate.costNanos)} for the run (${decision.savingsPercent}% cheaper)`,
      '',
      `${decision.switch ? 'SAFE TO SWITCH' : 'DO NOT SWITCH'}: ${decision.reasons.join('; ')}`,
      '',
    ].join('\n'),
  );
}
process.exit(decision.switch ? 0 : 1);
