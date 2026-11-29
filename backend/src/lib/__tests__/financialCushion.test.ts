import { describe, expect, it } from 'vitest';
import { calculateCushion } from '../financialCushion';

const finances = {
  cash: 4_000,
  retirementSavings: 10_000,
  nextYearAge: 64,
  thisYearIncome: 8_000,
  thisYearExpenses: 10_000,
  nextYearIncome: 10_000,
  nextYearExpenses: 10_000,
};

describe('financial cushion', () => {
  it('uses the selected level to distinguish a surplus, an exact match, and a deficit for the same projected balance', () => {
    expect([1, 2, 3, 4, 5].map((level) => calculateCushion({ ...finances, level }))).toEqual([
      { level: 1, target: 1_000, current: 2_000, difference: 1_000 },
      { level: 2, target: 1_500, current: 2_000, difference: 500 },
      { level: 3, target: 2_000, current: 2_000, difference: 0 },
      { level: 4, target: 2_500, current: 2_000, difference: -500 },
      { level: 5, target: 3_000, current: 2_000, difference: -1_000 },
    ]);
  });

  it('counts retirement savings when the player reaches the penalty-free age in the forecast year', () => {
    expect(calculateCushion({ ...finances, level: 3, nextYearAge: 64 }).current).toBe(2_000);
    expect(calculateCushion({ ...finances, level: 3, nextYearAge: 65 }).current).toBe(12_000);
  });

  it('counts money needed to cover unpaid bills as part of the deficit', () => {
    expect(calculateCushion({ ...finances, level: 3, nextYearIncome: 6_999.99 })).toEqual({
      level: 3, target: 2_000, current: -1_000.01, difference: -3_000.01,
    });
  });
});
