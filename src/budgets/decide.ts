/**
 * The budget decision, as a pure function: given what a scope has spent,
 * what other calls in flight have reserved, and what this call may cost,
 * what happens to it?
 *
 * Budgets are enforced before the call, on an estimate, and settled after
 * it, on the real cost. The estimate is deliberately pessimistic (the full
 * output limit), so a call can't sneak past the cap by being optimistic.
 */
export interface BudgetState {
  limitNanos: number;
  spentNanos: number;
  /** Estimates of calls in flight, this one included. */
  reservedNanos: number;
}

export interface BudgetRules {
  alertAt: number;
  onCap: 'downgrade' | 'reject';
  hardCapAt: number;
}

export type BudgetAction =
  /** Under the cap: go ahead. */
  | 'allow'
  /** At the cap: go ahead on the cheaper model. */
  | 'downgrade'
  /** Over the cap (or the hard cap): refuse. */
  | 'reject';

export interface BudgetDecision {
  action: BudgetAction;
  /** Committed plus in-flight spend, as a share of the budget. */
  usedShare: number;
}

export function decideBudget(
  state: BudgetState,
  rules: BudgetRules,
): BudgetDecision {
  const committed = state.spentNanos + state.reservedNanos;
  const usedShare = committed / state.limitNanos;

  if (usedShare <= 1) return { action: 'allow', usedShare };
  if (rules.onCap === 'reject') return { action: 'reject', usedShare };
  // Downgrading keeps work flowing past 100%, but not forever.
  if (usedShare > rules.hardCapAt) return { action: 'reject', usedShare };
  return { action: 'downgrade', usedShare };
}

const SEVERITY: Record<BudgetAction, number> = {
  allow: 0,
  downgrade: 1,
  reject: 2,
};

/** A call under several budgets (its team's and its feature's): the strictest wins. */
export function strictest(actions: BudgetAction[]): BudgetAction {
  return actions.reduce<BudgetAction>(
    (worst, a) => (SEVERITY[a] > SEVERITY[worst] ? a : worst),
    'allow',
  );
}

/** Has spend crossed a threshold with this call? Used to send each alert once. */
export function crossed(
  threshold: number,
  before: number,
  after: number,
): boolean {
  return before < threshold && after >= threshold;
}
