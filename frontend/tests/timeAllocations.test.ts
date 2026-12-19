import { describe, expect, it } from 'vitest';
import type { CartItem } from '../src/features/actions/actionsSlice';
import { planTime, type TimeItem } from '../src/features/actions/timeAllocations';

const cartLine = (actionId: string, actionName: string, timeBlocks: number, overrides: Partial<CartItem> = {}): CartItem => ({
  actionId, actionName, timeBlocks, ptoBlocks: 0, calculatedCost: 0, calculatedLemons: 0, quantity: 1,
  executionType: 'both', category: [], requiresPTO: false, allowsPTO: true, ...overrides,
});
const committed: TimeItem[] = [
  { category: 'sleep', subgroup: 'Sleep', label: 'Sleep', blocks: 20 },
  { category: 'work', subgroup: 'Full-time jobs', label: 'Cashier', blocks: 20 },
];

describe('time bar cart preview', () => {
  it('earmarks required blocks and leaves the rest unused before planning', () => {
    const { items } = planTime(60, committed, [], {}, [{ actionName: 'Get Housing', blocks: 2 }]);
    expect(items.filter(({ category }) => category === 'unused')).toEqual([
      { category: 'unused', subgroup: 'Required', label: 'Get Housing', blocks: 2 },
      { category: 'unused', subgroup: 'Free', label: 'Available for other actions', blocks: 18 },
    ]);
    expect(items.some(({ category }) => category === 'school')).toBe(false);
  });

  it('moves cart actions to their categories, takes leave out of work, and uses every free block', () => {
    const { items, overbooked } = planTime(60, committed, [
      cartLine('study', 'Study', 16, { schoolBreakBlocks: 2, quantity: 2 }),
      cartLine('home', 'Get Housing', 1, { ptoBlocks: 2 }),
    ], { study: { category: 'school', subgroup: 'Schoolwork' }, home: { category: 'homeAuto', subgroup: 'Housing' } },
    [{ actionName: 'Get Housing', blocks: 2 }], 1);
    expect(items.filter(({ inCart }) => inCart).map(({ category, blocks }) => [category, blocks])).toEqual([
      ['school', 18], ['homeAuto', 3], ['homeAuto', 1],
    ]);
    expect(items.find(({ label }) => label === 'Cashier')?.blocks).toBe(18);
    expect(items.some(({ category }) => category === 'unused')).toBe(false);
    expect(overbooked).toBe(0);
    expect(committed[1].blocks).toBe(20);
  });
});
