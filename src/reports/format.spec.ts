import { describe, expect, it } from 'vitest';
import { table } from './format.js';
import { monthRange } from './report.service.js';

describe('monthRange', () => {
  it('spans a calendar month in UTC', () => {
    expect(monthRange('2026-12')).toEqual({
      from: new Date('2026-12-01T00:00:00Z'),
      to: new Date('2027-01-01T00:00:00Z'),
    });
  });

  it.each(['2026-13', '2026-1', 'december'])('refuses %j', (month) => {
    expect(() => monthRange(month)).toThrow(/YYYY-MM/);
  });
});

describe('table', () => {
  it('aligns text left and numbers right', () => {
    expect(
      table(
        [
          { team: 'support', costUsd: '12.50' },
          { team: 'ops', costUsd: '3.10' },
        ],
        'Spend',
      ),
    ).toBe(
      [
        'Spend',
        '  team     costUsd',
        '  -------  -------',
        '  support    12.50',
        '  ops         3.10',
        '',
      ].join('\n'),
    );
  });

  it('says so when there is nothing', () => {
    expect(table([], 'Budgets')).toBe('Budgets\n  (none)\n');
  });
});
