import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { getActionTimeBudget, type BudgetPlayer } from '../actionTimeBudget';
import { actionTimeBucket, currentTimeItems, recordedTimeByYear, summarizeTime } from '../timeAllocations';

const action = (name: string, category: string[], effects = {}, costFormula = 'none') => ({ name, category, effects, costFormula });

describe('time allocation', () => {
  it('classifies game actions once, using paid work, deeds, schoolwork and household participation', () => {
    expect(actionTimeBucket(action('Babysit', ['community'], { incomePerBlock: 150 })).category).toBe('work');
    expect(actionTimeBucket(action('Find a Job', ['career'])).category).toBe('work');
    expect(actionTimeBucket(action('Teach Summer Courses', ['community'], { teacherIncome: 20_000 })).category).toBe('work');
    expect(actionTimeBucket(action('Volunteer', ['community'], { isGoodDeedOpportunity: true })).category).toBe('goodDeeds');
    expect(actionTimeBucket(action('Attend Classes', ['schoolwork'])).category).toBe('school');
    expect(actionTimeBucket(action('Find Love', ['family'])).category).toBe('family');
    expect(actionTimeBucket(action('Get Transportation', ['home-auto'])).category).toBe('homeAuto');
    const zoo = action('Go to the Zoo', ['entertainment', 'animals'], {}, 'per_person_per_time_block');
    expect(actionTimeBucket(zoo, 1)).toEqual({ category: 'activities', subgroup: 'Entertainment' });
    expect(actionTimeBucket(zoo, 2)).toEqual({ category: 'family', subgroup: 'Family actions' });
  });

  it('balances a year with leave, school break, an emergency, and a deed for another player', async () => {
    const player: BudgetPlayer & { gameSessionId: string } = {
      id: 'player', gameSessionId: 'session', location: 'city', childcarePlan: 'none', spouse: null,
      housingOwnerships: [{ endAge: null, housing: { type: 'couch' } }], children: [], pets: [{ isAlive: true }],
      educations: [{ isActive: true, graduated: false, isPartTime: true }],
      employments: [{ isActive: true, isSeasonal: false, isPartTime: false, chosenLocation: 'suburb',
        ptoUsed: 2, ptoRemaining: 0, unpaidTimeOffRemaining: 1, job: { title: 'Cashier', timeBlocks: 20 } }],
    };
    const data = {
      actionHistory: {
        findFirst: vi.fn().mockResolvedValue({ count: 1 }),
        aggregate: vi.fn().mockResolvedValue({ _sum: { activityBlocks: 13, schoolBreakBlocks: 4, ptoBlocks: 2, unpaidBlocks: 1 } }),
        findMany: vi.fn().mockResolvedValue([
          { year: 3, action: action('Study', ['schoolwork']), totalTimeBlocks: 4, familyTimeBlocks: 0 },
          { year: 3, action: action('Take a Mental Health Day', ['mental-health']), totalTimeBlocks: 3, familyTimeBlocks: 0 },
          { year: 3, action: action('Go to the Zoo', ['entertainment'], {}, 'per_person'), totalTimeBlocks: 13, familyTimeBlocks: 5 },
        ]),
      },
      cardEvent: { findMany: vi.fn().mockResolvedValue([
        { playerId: 'player', year: 3, effectsApplied: { timeBlocksLost: 2 }, goodDeedResponses: [], card: { name: 'Major Health Problem' } },
        { playerId: 'other', year: 3, effectsApplied: { timeBlocksLost: 4 },
          goodDeedResponses: [{ playerId: 'player', accepted: true, optionIndex: 0, timeBlocks: 1 }],
          card: { name: 'Food Poisoning', goodDeedOptions: [{ description: 'Make soup' }] } },
      ]) },
    };
    const db = data as unknown as Prisma.TransactionClient;
    const time = await getActionTimeBudget(player, 3, db);
    const items = await currentTimeItems(db, player, 3, time);
    expect(items).toContainEqual({ category: 'goodDeeds', subgroup: 'Helped another player', label: 'Make soup (Food Poisoning)', blocks: 1 });
    expect(items).toContainEqual({ category: 'emergency', subgroup: 'Life events', label: 'Major Health Problem', blocks: 2 });
    expect(summarizeTime(items, 60)).toEqual({ sleep: 19, work: 18, school: 4, family: 7, homeAuto: 1,
      activities: 11, emergency: 2, goodDeeds: 1, unused: 0 });
    expect(summarizeTime((await recordedTimeByYear(db, player.id, player.gameSessionId)).get(3)!, 60, true)).toMatchObject({
      work: null, school: 4, family: 5, homeAuto: null, unused: null,
    });
  });
});
