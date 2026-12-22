import { describe, expect, it } from 'vitest';
import { academicBlockTarget, quoteAcademicAction } from '../academicActions';
import { calculateActionCost, type ActionRow } from '../actions';
import { applyScholarshipsToTuition } from '../expenses';
import { continuingEducationNeeded } from '../jobs';
import { annualSolarLemons } from '../housing';

describe('action progression', () => {
  it('quotes doctoral STEM schoolwork at the part-time time and stress rates', () => {
    const research = {
      name: 'Research', category: ['schoolwork'], minTimeBlocks: 1, maxTimeBlocks: null,
      effects: { timeBlocksByProgram: { doctorate: 10 }, stressByProgram: { doctorate: { H: 25, S: 27 } } },
    } as ActionRow;
    expect(quoteAcademicAction(research, { program: { name: 'Physics', type: 'doctorate', isStem: true }, isPartTime: true }))
      .toMatchObject({ minTimeBlocks: 5, maxTimeBlocks: 5, effects: { stress: 14 } });
    expect(academicBlockTarget('doctorate', true, 90, 95)).toBe(10);
  });

  it('uses only enough awarded scholarship money to pay tuition and rolls the balance forward', () => {
    const education = { isPartTime: true, program: { tuitionFullTime: 20_000, tuitionPartTime: null },
      scholarships: [{ year: 2, amount: 5000 }, { year: 3, amount: 8000 }, { year: 4, amount: 1000 }] };
    const settled = applyScholarshipsToTuition(education, 3);
    expect(settled).toEqual({ tuition: 0, scholarships: [{ year: 2, amount: 0 }, { year: 3, amount: 3000 }, { year: 4, amount: 1000 }] });
    expect(applyScholarshipsToTuition({ ...education, scholarships: settled.scholarships }, 4).tuition).toBe(6000);
  });

  it('uses the latest employment and credits completed refresher blocks only toward degree jobs', () => {
    const job = { title: 'Engineer', requirements: { educationIds: ['engineering'] } };
    const record = { isActive: false, yearsOfService: 3, job: { title: job.title } };
    const player = { age: 40, employments: [{ ...record, endAge: 28 }, { ...record, endAge: 34, continuingEducationBlocks: 2 }] };
    expect(continuingEducationNeeded(job, player)).toBe(4);
    expect(continuingEducationNeeded(job, { ...player, age: 60 })).toBe(18);
    expect(continuingEducationNeeded({ ...job, requirements: { education: 'none' } }, player)).toBe(0);
  });

  it('prices senior discounts per eligible person rather than for the whole household', () => {
    const action = {
      cost: 35, baseCost: null, seniorDiscount: true, discounts: { seniorCost: 20 },
      costFormula: 'per_person_per_time_block', effects: {},
    } as ActionRow;
    expect(calculateActionCost({ action, timeBlocks: 2, familySize: 3, playerAge: 60, seniorCount: 1,
      playerJobTitles: [], hasInsurance: false, hasBike: false })).toBe(180);
    expect(calculateActionCost({ action, timeBlocks: 2, familySize: 1, playerAge: 70, seniorCount: 1,
      playerJobTitles: [], hasInsurance: false, hasBike: false })).toBe(40);
  });

  it('grants annual solar lemons for current and legacy improvement records', () => {
    expect(annualSolarLemons([{ type: 'solar_panels' }])).toBe(2);
    expect(annualSolarLemons([{ type: 'solarPanels' }])).toBe(2);
    expect(annualSolarLemons([{ type: 'pool' }])).toBe(0);
  });
});
