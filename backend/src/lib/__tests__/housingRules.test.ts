import { describe, expect, it } from 'vitest';
import { discretionaryActivityBlocks, getRequiredActions } from '../actionRequirements';
import { calculateGroceries } from '../expenses';
import { canStartWithParents } from '../housingRules';
import { calculateTimeBlocks, type PlayerTimeBlockInput } from '../timeBlocks';

describe('starting housing', () => {
  it.each([22, -1])('starts with parents when the roll allows housing through age %s', (maxParentAge) => {
    const startsWithParents = canStartWithParents(0, 18, maxParentAge);
    expect(startsWithParents).toBe(true);
    expect(getRequiredActions({
      currentYear: 0, age: 18, parentMaxAge: maxParentAge,
      activeHousingType: startsWithParents ? 'parent' : null, couchSurfYearsUsed: 0, hasVehicle: false,
    }).map((action) => action.actionName)).toEqual(['Get Transportation']);
  });

  it('does not assign parents’ housing without permission or outside the first year', () => {
    expect(canStartWithParents(0, 18, null)).toBe(false);
    expect(canStartWithParents(0, 18, undefined)).toBe(false);
    expect(canStartWithParents(0, 23, 22)).toBe(false);
    expect(canStartWithParents(1, 19, -1)).toBe(false);
  });
});

it('reserves time in the move-out year, including when evaluating optional deeds', () => {
  const input = { currentYear: 4, age: 22, parentMaxAge: 22, activeHousingType: 'parent', couchSurfYearsUsed: 0, hasVehicle: true };
  expect(getRequiredActions({ ...input, age: 21 })).toEqual([]);
  const required = getRequiredActions(input);
  expect(required).toEqual([expect.objectContaining({ actionName: 'Get Housing', blocks: 2 })]);
  expect(discretionaryActivityBlocks({ activityBlocks: 2, schoolBreakBlocks: 0 }, required)).toBe(0);
  expect(discretionaryActivityBlocks({ activityBlocks: 2, schoolBreakBlocks: 1 }, required)).toBe(1);
});

it('waives grocery costs only while living with parents', () => {
  const player = { maritalStatus: 'single', children: [], housingOwnerships: [
    { housing: { type: 'parent' }, isRental: false, improvements: [] },
  ] };
  expect(calculateGroceries(player, 1.2, 0.1)).toBe(0);
  expect(calculateGroceries({ ...player, housingOwnerships: [] }, 1.2, 0.1)).toBe(3240);
});

it('uses one activity block for Moving while couch-surfing without growing the annual budget', () => {
  const player: PlayerTimeBlockInput = {
    employments: [], educations: [], children: [], pets: [],
    playerHousingLocation: 'city', spouse: null, childcarePlan: 'none',
  };
  const atParents = calculateTimeBlocks({ ...player, playerHousingType: 'parent' });
  const onCouch = calculateTimeBlocks({ ...player, playerHousingType: 'couch' });
  expect(atParents.moving).toBe(0);
  expect(onCouch.moving).toBe(1);
  expect(onCouch.activities).toBe(atParents.activities - 1);
  expect(onCouch.total).toBe(60);
  expect(onCouch).not.toHaveProperty('chores');
});
