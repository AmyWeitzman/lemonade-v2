import { prisma } from './prisma';
import type { Prisma } from '@prisma/client';
import { readGoodDeedResponses } from './goodDeeds';
import { canTakeMentalHealthLeave, remainingActionTime, schoolBreakAllowance } from './actionTime';
import { calculateTimeBlocks, type ChildcarePlan, type PlayerTimeBlockInput } from './timeBlocks';
import { internshipWorkBlocks } from './internship';

export const STAY_UP_LATE = 'Stay Up Late';

type Employment = Omit<PlayerTimeBlockInput['employments'][number], 'chosenLocation'> & {
  chosenLocation?: string;
  isSeasonal: boolean;
  ptoRemaining: number;
  unpaidTimeOffRemaining: number;
  job: { title: string; timeBlocks: number };
};

export interface BudgetPlayer {
  id: string;
  didInternshipThisYear?: boolean;
  location: string;
  childcarePlan: string;
  spouse: unknown;
  housingOwnerships: { endAge: number | null; housing: { type: string } }[];
  employments: Employment[];
  educations: PlayerTimeBlockInput['educations'];
  children: PlayerTimeBlockInput['children'];
  pets: PlayerTimeBlockInput['pets'];
}

export async function getActionTimeBudget(player: BudgetPlayer & { gameSessionId: string }, year: number, db: Prisma.TransactionClient = prisma) {
  const { _sum } = await db.actionHistory.aggregate({
    where: { playerId: player.id, year },
    _sum: { activityBlocks: true, schoolBreakBlocks: true, ptoBlocks: true, unpaidBlocks: true },
  });
  const deedEvents = await db.cardEvent.findMany({
    where: { year, player: { gameSessionId: player.gameSessionId },
      OR: [{ playerId: player.id }, { card: { isGoodDeedOpportunity: true } }] },
    select: { playerId: true, effectsApplied: true, goodDeedResponses: true },
  });
  const deedBlocks = deedEvents.reduce((sum, event) => sum + readGoodDeedResponses(event.goodDeedResponses)
    .reduce((blocks, response) => blocks + (response.playerId === player.id ? response.timeBlocks ?? 0 : 0), 0), 0);
  const active = player.employments.filter((e) => e.isActive);
  const paidUsed = _sum.ptoBlocks ?? 0;
  const unpaidUsed = _sum.unpaidBlocks ?? 0;
  const openingBlocksLost = deedEvents.reduce((sum, event) => sum + (event.playerId === player.id
    ? (event.effectsApplied as { timeBlocksLost?: number })?.timeBlocksLost ?? 0 : 0), 0);
  const usedActivity = (_sum.activityBlocks ?? 0) + deedBlocks + openingBlocksLost;
  const usedBreak = _sum.schoolBreakBlocks ?? 0;
  const lateNights = await db.actionHistory.findFirst({
    where: { playerId: player.id, year, action: { name: STAY_UP_LATE } }, select: { count: true },
  });
  const base = calculateTimeBlocks({
    ...player,
    sleepBlocksLost: lateNights?.count ?? 0,
    workBlocksFreed: player.didInternshipThisYear ? internshipWorkBlocks(active) : 0,
    playerHousingLocation: player.location,
    playerHousingType: player.housingOwnerships.find((h) => h.endAge === null)?.housing.type,
    childcarePlan: player.childcarePlan as ChildcarePlan,
    spouse: player.spouse as PlayerTimeBlockInput['spouse'],
    employments: active.map((e) => ({
      ...e,
      chosenLocation: e.chosenLocation ?? player.location,
      job: { timeBlocks: e.isSeasonal ? Math.ceil(e.job.timeBlocks / 4) : e.job.timeBlocks },
    })),
  });
  // Direct action PTO is already spent. Standalone PTO converted to activity by
  // the PTO route remains in the general activity budget until used.
  const capacity = Math.max(0, base.activities - Math.min(base.ptoUsed, paidUsed));
  const allowance = schoolBreakAllowance(
    active.map((e) => ({ title: e.job.title, isSeasonal: e.isSeasonal })),
    player.educations.some((e) => e.isActive && !e.graduated),
  );
  return {
    ...remainingActionTime(capacity, allowance, usedActivity, usedBreak),
    ptoBlocks: active.reduce((sum, e) => sum + e.ptoRemaining, 0),
    unpaidBlocks: active.reduce((sum, e) => sum + (e.isSeasonal ? 0 : e.unpaidTimeOffRemaining), 0),
    mentalHealthLeaveBlocks: active.reduce((sum, e) => sum + (canTakeMentalHealthLeave(e) ? e.unpaidTimeOffRemaining : 0), 0),
    usedActivity, usedBreak, paidUsed, unpaidUsed,
    breakdown: { ...base, work: Math.max(0, base.work - unpaidUsed), activities: base.activities + Math.min(base.work, unpaidUsed) },
  };
}
