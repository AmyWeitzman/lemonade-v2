import type { Prisma } from '@prisma/client';
import { getActionTimeBudget } from './actionTimeBudget';
import { getHouseholdVehicles, getRequiredActions } from './actionRequirements';
import type { ParentContributions } from './playerInit';

export class ActionTimeConflict extends Error {}

/** Charge actions that finish in dedicated routes rather than the cart checkout. */
export async function recordStandaloneActionTime(tx: Prisma.TransactionClient, input: {
  playerId: string; actionName: string; blocks: number; expectedUpdate: Date; lemons?: number; workBlocksFreed?: number; requiresSingle?: boolean;
}) {
  const { playerId, actionName, blocks, expectedUpdate, lemons = 0, workBlocksFreed = 0, requiresSingle } = input;
  const player = await tx.player.findUniqueOrThrow({ where: { id: playerId }, include: {
    gameSession: { select: { currentYear: true, status: true } },
    employments: { include: { job: true } }, educations: true, children: true, pets: true,
    housingOwnerships: { where: { endAge: null }, include: { housing: true } },
    vehicleOwnerships: { where: { endAge: null }, include: { vehicle: true } },
  } });
  const { currentYear: year, status } = player.gameSession;
  if (!player.isAlive || player.yearComplete || status === 'ended' || (requiresSingle && player.maritalStatus === 'married')) {
    throw new ActionTimeConflict(`${actionName} is not available right now.`);
  }
  if (player.updatedAt.getTime() !== expectedUpdate.getTime()) throw new ActionTimeConflict('Your schedule changed. Please try again.');
  const home = player.housingOwnerships[0]?.housing;
  const required = getRequiredActions({ currentYear: year, age: player.age, player, household: player,
    activeHousingType: home?.type ?? null, activeHousingLimits: home, couchSurfYearsUsed: player.couchSurfYearsUsed,
    parentMaxAge: (player.parentContributions as ParentContributions | null)?.maxParentAge,
    householdVehicles: getHouseholdVehicles(player), hasVehicle: player.vehicleOwnerships.some((vehicle) => !vehicle.isSpouseVehicle),
  });
  const budget = await getActionTimeBudget(player, year, tx);
  const free = budget.activityBlocks + Math.min(workBlocksFreed, budget.breakdown.work);
  if (free < blocks || free + budget.schoolBreakBlocks < blocks + required.reduce((sum, action) => sum + action.blocks, 0)) {
    throw new ActionTimeConflict(`${actionName} requires ${blocks} available activity blocks.`);
  }
  const claimed = await tx.player.updateMany({ where: { id: playerId, updatedAt: expectedUpdate, yearComplete: false }, data: {
    updatedAt: new Date(Math.max(Date.now(), expectedUpdate.getTime() + 1)),
  } });
  if (!claimed.count) throw new ActionTimeConflict('Your schedule changed. Please try again.');
  const { id: actionId } = await tx.action.findUniqueOrThrow({ where: { name: actionName }, select: { id: true } });
  await tx.actionHistory.upsert({ where: { playerId_actionId_year: { playerId, actionId, year } },
    create: { playerId, actionId, year, totalTimeBlocks: blocks, activityBlocks: blocks, lemonsEarned: lemons },
    update: { count: { increment: 1 }, totalTimeBlocks: { increment: blocks }, activityBlocks: { increment: blocks }, lemonsEarned: { increment: lemons } },
  });
}
