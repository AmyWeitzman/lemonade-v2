import { describe, expect, it } from 'vitest';
import { actionPay, checkActionEligibility, priceActionForYear, type ActionRow, type PlayerForEligibility } from '../actions';
import { getRequiredActions } from '../actionRequirements';

const studentTeach = { name: 'Student Teach', requirements: { eligibleProgramNames: ['Teaching Credential'] } } as ActionRow;
const player: PlayerForEligibility = { age: 20, health: 100, skills: {}, traits: {}, certifications: [], isRetired: false,
  location: 'city', educations: [], housingOwnerships: [], employments: [], children: [], vehicleOwnerships: [] };

describe('action rules and prices', () => {
  it('quotes flat, per-block, skill-tier, and job-based pay', () => {
    expect(actionPay({ incomePerBlock: 150 }, {}, {}, [])).toEqual({ flat: 0, perBlock: 150 });
    expect(actionPay({ income: 400 }, {}, {}, [])).toEqual({ flat: 400, perBlock: 0 });
    expect(actionPay({ incomePerBlock: { skill31to50: 300 } }, { math: 40 }, {}, []).perBlock).toBe(300);
    expect(actionPay({ teacherIncome: 20000, professorIncome: 30000 }, {}, {}, ['Professor']).flat).toBe(30000);
    expect(actionPay({ salaryFormula: { inputs: ['writing', 'creativity'], tiers: [{ max: 149, income: 25000 }, { min: 150, income: 50000 }] } }, { writing: 80 }, { creativity: 70 }, []).flat).toBe(50000);
  });
  it('requires eligible teaching enrollment, not merely active enrollment', () => {
    const enrollment = { programType: 'credential', programName: 'Teaching Credential', isActive: true, graduated: false };
    expect(checkActionEligibility(studentTeach, player).eligible).toBe(false);
    expect(checkActionEligibility(studentTeach, { ...player, educations: [{ ...enrollment, programName: 'Law School' }] }).eligible).toBe(false);
    expect(checkActionEligibility(studentTeach, { ...player, educations: [{ ...enrollment, graduated: true }] }).eligible).toBe(false);
    expect(checkActionEligibility(studentTeach, { ...player, educations: [enrollment] }).eligible).toBe(true);
  });

  it('requires transportation after year zero even when the player lives with parents', () => {
    const input = { currentYear: 2, age: 20, activeHousingType: 'parent', parentMaxAge: 21, couchSurfYearsUsed: 0, hasVehicle: false };
    expect(getRequiredActions(input).map(({ actionName }) => actionName)).toEqual(['Get Transportation']);
    expect(getRequiredActions({ ...input, hasVehicle: true })).toEqual([]);
  });

  it('quotes action prices and fixed options on the session’s three-year cycle', () => {
    const action = { cost: 105, baseCost: 10, userInput: { options: [{ cost: 133 }] }, discounts: { seniorCost: 45 } } as ActionRow;
    expect([0, 2, 3, 5, 6].map((year) => priceActionForYear(action, year).cost)).toEqual([105, 105, 116, 116, 128]);
    expect(priceActionForYear(action, 3)).toMatchObject({ baseCost: 11, userInput: { options: [{ cost: 146 }] }, discounts: { seniorCost: 50 } });
    expect(action.cost).toBe(105);
  });
});
