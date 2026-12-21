import { describe, expect, it } from 'vitest';
import {
  crossed,
  decideBudget,
  strictest,
  type BudgetRules,
} from './decide.js';

const downgrade: BudgetRules = {
  alertAt: 0.8,
  onCap: 'downgrade',
  hardCapAt: 1.2,
};
const reject: BudgetRules = { ...downgrade, onCap: 'reject' };
const state = (spent: number, reserved: number) => ({
  limitNanos: 100,
  spentNanos: spent,
  reservedNanos: reserved,
});

describe('decideBudget', () => {
  it('allows calls while committed spend stays within the budget', () => {
    expect(decideBudget(state(50, 10), downgrade)).toEqual({
      action: 'allow',
      usedShare: 0.6,
    });
    expect(decideBudget(state(90, 10), downgrade).action).toBe('allow');
  });

  it('counts calls in flight, so ten parallel calls cannot all squeeze under the cap', () => {
    expect(decideBudget(state(60, 50), reject).action).toBe('reject');
  });

  it('downgrades past the cap when the budget says so', () => {
    expect(decideBudget(state(95, 10), downgrade).action).toBe('downgrade');
  });

  it('rejects past the cap when the budget says so', () => {
    expect(decideBudget(state(95, 10), reject).action).toBe('reject');
  });

  it('rejects even downgraded work past the hard cap', () => {
    expect(decideBudget(state(115, 10), downgrade).action).toBe('reject');
  });
});

describe('strictest', () => {
  it('lets the strictest budget win', () => {
    expect(strictest(['allow', 'downgrade'])).toBe('downgrade');
    expect(strictest(['downgrade', 'reject', 'allow'])).toBe('reject');
    expect(strictest([])).toBe('allow');
  });
});

describe('crossed', () => {
  it('is true only for the call that crosses the threshold', () => {
    expect(crossed(0.8, 0.79, 0.81)).toBe(true);
    expect(crossed(0.8, 0.81, 0.85)).toBe(false);
    expect(crossed(0.8, 0.5, 0.7)).toBe(false);
  });
});
