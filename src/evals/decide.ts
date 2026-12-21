/**
 * The pass bar: when is a cheaper model good enough to take over a task?
 *
 * Three rules, all of which must hold:
 *
 * 1. An absolute floor (`minPassRate`). A candidate that fails one case in
 *    five is not good enough, however cheap and however bad the current
 *    model is.
 * 2. A tolerated drop (`maxDrop`) against the current model on the same
 *    cases. "As good as today, give or take one case in twenty" is a
 *    decision a product owner can sign; "it passed most of them" is not.
 * 3. Every critical case passes. Some answers are not averaged away.
 *
 * Cost is reported, never weighed against quality inside the rule: the bar
 * decides whether the switch is safe; the savings decide whether it is
 * worth doing.
 */
export interface PassBar {
  minPassRate: number;
  maxDrop: number;
}

export const DEFAULT_PASS_BAR: PassBar = { minPassRate: 0.9, maxDrop: 0.05 };

export interface ModelRun {
  model: string;
  results: Array<{
    id: string;
    pass: boolean;
    critical: boolean;
    costNanos: number;
  }>;
}

export interface SwitchDecision {
  switch: boolean;
  reasons: string[];
  current: { model: string; passRate: number; costNanos: number };
  candidate: { model: string; passRate: number; costNanos: number };
  /** Positive: the candidate is cheaper. Over the same cases. */
  savingsPercent: number;
}

export function passRate(run: ModelRun): number {
  return run.results.length === 0
    ? 0
    : run.results.filter((r) => r.pass).length / run.results.length;
}

export function decideSwitch(
  current: ModelRun,
  candidate: ModelRun,
  bar: PassBar = DEFAULT_PASS_BAR,
): SwitchDecision {
  const currentRate = passRate(current);
  const candidateRate = passRate(candidate);
  const cost = (run: ModelRun) =>
    run.results.reduce((sum, r) => sum + r.costNanos, 0);
  const currentCost = cost(current);
  const candidateCost = cost(candidate);
  const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;

  const reasons: string[] = [];
  if (candidateRate < bar.minPassRate) {
    reasons.push(
      `pass rate ${pct(candidateRate)} is below the floor of ${pct(bar.minPassRate)}`,
    );
  }
  if (currentRate - candidateRate > bar.maxDrop + 1e-9) {
    reasons.push(
      `pass rate drops from ${pct(currentRate)} to ${pct(candidateRate)}, more than the ${pct(bar.maxDrop)} allowed`,
    );
  }
  const failedCritical = candidate.results
    .filter((r) => r.critical && !r.pass)
    .map((r) => r.id);
  if (failedCritical.length > 0) {
    reasons.push(`critical cases fail: ${failedCritical.join(', ')}`);
  }
  const safe = reasons.length === 0;
  if (safe) {
    reasons.push(
      `pass rate ${pct(candidateRate)} (current ${pct(currentRate)}) meets the bar and no critical case fails`,
    );
  }

  return {
    switch: safe,
    reasons,
    current: {
      model: current.model,
      passRate: currentRate,
      costNanos: currentCost,
    },
    candidate: {
      model: candidate.model,
      passRate: candidateRate,
      costNanos: candidateCost,
    },
    savingsPercent:
      currentCost === 0
        ? 0
        : Math.round(((currentCost - candidateCost) / currentCost) * 1000) / 10,
  };
}
