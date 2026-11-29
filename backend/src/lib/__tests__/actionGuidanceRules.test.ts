import { describe, expect, it } from 'vitest';
import { isPerFamilyMemberAction } from '../actionGuidanceRules';
import { CPR_ACTION, getCapacityIssues, getRequiredActions } from '../actionRequirements';
import { rollBirths, rollConception } from '../expectedBirths';

describe('action guidance rules', () => {
  it('recognizes per-household activities without treating gifts to grandkids as household spending', () => {
    expect(isPerFamilyMemberAction({ name: 'Go to the Zoo', costFormula: 'per_person_per_time_block' })).toBe(true);
    expect(isPerFamilyMemberAction({ name: 'Spend Money on Grandkids', costFormula: 'per_person' })).toBe(false);
  });

  it('explains the specific housing limit when a child joins the household', () => {
    const input = {
      currentYear: 2, activeHousingType: 'apartment', age: 20, parentMaxAge: null,
      couchSurfYearsUsed: 0, hasVehicle: true,
      activeHousingLimits: { name: 'One-Bedroom', maxOccupancy: 2, maxKids: 0 },
      household: { maritalStatus: 'married', children: [{ age: 0 }] },
    };
    expect(getRequiredActions(input)).toEqual([expect.objectContaining({ actionName: 'Get Housing', reason: 'One-Bedroom doesn’t allow children.' })]);
    expect(getRequiredActions({ ...input, activeHousingLimits: { ...input.activeHousingLimits, maxKids: -1 } })[0]?.reason)
      .toBe('One-Bedroom fits 2; your household has 3 people.');
    expect(getRequiredActions({ ...input, household: { ...input.household, children: [{ age: 18 }] } })).toEqual([]);
  });

  it('recommends upgrades before twins arrive, then requires them if the household outgrows both', () => {
    const input = {
      currentYear: 2, activeHousingType: 'apartment', age: 20, parentMaxAge: null,
      couchSurfYearsUsed: 0, hasVehicle: true,
      activeHousingLimits: { name: 'Apartment', maxOccupancy: 3, maxKids: 1 },
      householdVehicles: [{ name: 'Compact', passengerCapacity: 3 }],
      household: { maritalStatus: 'married', children: [] },
      player: { certifications: [], employments: [] },
    };
    expect(getRequiredActions(input)).toEqual([]);
    expect(getCapacityIssues(input, { babies: 2 })).toEqual([
      { actionName: 'Get Housing', reason: 'Expecting 2 babies next year. Apartment allows 1 child; you will have 2 under 18.' },
      { actionName: 'Get Transportation', reason: 'Expecting 2 babies next year. Compact seats 3; your household will need 4 seats.' },
    ]);
    expect(getRequiredActions({ ...input, currentYear: 3, household: { ...input.household, children: [{ age: 0 }, { age: 0 }] } })
      .map((action) => action.actionName)).toEqual(['Get Housing', 'Get Transportation']);
  });

  it('accounts for a child turning 18 before the birth', () => {
    expect(getCapacityIssues({ household: { maritalStatus: 'married', children: [{ age: 17 }] },
      activeHousingLimits: { name: 'Apartment', maxOccupancy: 3, maxKids: 1 },
      householdVehicles: [{ name: 'Compact', passengerCapacity: 3 }] }, { babies: 1 })).toEqual([]);
  });

  it('records the expected count separately from next-year birth outcomes', () => {
    const rolls = [0.1, 0.03, 0.2, 0.99];
    const random = () => rolls.shift()!;
    const expected = rollConception(28, random);
    expect(expected).toBe(2);
    expect(rollBirths(expected, 28, random)).toBe(1);
  });

  it('requires renewed CPR only when a current job needs it and the certification is expired', () => {
    const input = { currentYear: 4, activeHousingType: 'apartment', age: 22, parentMaxAge: null, couchSurfYearsUsed: 0, hasVehicle: true };
    const job = { title: 'Teacher', requirements: { certifications: ['CPR'] } };
    const expired = [{ type: 'cpr', grantedYear: 1, expiresYear: 3 }];
    const required = (certifications: unknown, isActive: boolean) => getRequiredActions({ ...input, player: {
      certifications, employments: [{ isActive, job }],
    } });
    expect(required(expired, true)).toEqual([expect.objectContaining({ actionName: CPR_ACTION, blocks: 0 })]);
    expect(required(expired, false)).toEqual([]);
    expect(required([{ ...expired[0], expiresYear: 4 }], true)).toEqual([]);
  });
});
