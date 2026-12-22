import { getGoodDeedMultiplier } from './cards';
import type { Prisma } from '@prisma/client';
import { adjustPitcherLemons } from './pitcher';

/** Store action-triggered opportunities in the same response queue as card deeds. */
export async function createActionDeedOpportunity(tx: Prisma.TransactionClient, playerId: string, year: number, actionName: string) {
  const id = `action-deed:${actionName}`;
  await tx.card.upsert({ where: { id }, update: {}, create: {
    id, name: actionName, type: 'good', frequency: 0, isGoodDeedOpportunity: true,
    goodDeedOptions: [{ description: 'Volunteer in your community', cost: 0, timeBlocks: 1 }],
  } });
  return tx.cardEvent.create({ data: { playerId, year, cardId: id }, select: { id: true } });
}

export interface GoodDeedResponse {
  playerId: string;
  accepted: boolean;
  optionIndex?: number;
  timeBlocks?: number;
}

export function readGoodDeedResponses(value: unknown): GoodDeedResponse[] {
  return Array.isArray(value) ? value as GoodDeedResponse[] : [];
}

interface DeedOption {
  description: string;
  cost: number;
  timeBlocks: number;
  location?: 'same_home_and_work' | 'same_home_or_work' | 'different_location';
  minCompassion?: number;
}

interface DeedPlayer {
  location: string;
  employments: { chosenLocation: string; isActive: boolean }[];
}

export function cardDeedOptions(
  rawOptions: unknown,
  player: DeedPlayer & { money: number; traits: unknown },
  source: DeedPlayer,
  availableBlocks: number,
) {
  const sameHome = player.location === source.location;
  const sameWork = player.employments.some((job) => job.isActive &&
    source.employments.some((other) => other.isActive && other.chosenLocation === job.chosenLocation));
  const location = sameHome && sameWork ? 'same_home_and_work' :
    sameHome || sameWork ? 'same_home_or_work' : 'different_location';
  const compassion = (player.traits as Record<string, number> | null)?.compassion ?? 0;
  const options = Array.isArray(rawOptions) ? rawOptions as DeedOption[] : [];
  return options.flatMap(({ description, cost, timeBlocks, location: requiredLocation, minCompassion }, index) => {
    if (requiredLocation && requiredLocation !== location) return [];
    const unavailableReason = minCompassion !== undefined && compassion < minCompassion
      ? `Requires ${minCompassion} compassion.`
      : cost > player.money ? 'Not enough money.'
      : timeBlocks > availableBlocks ? 'Not enough activity time blocks.' : null;
    return [{ index, description, cost, timeBlocks, unavailableReason }];
  });
}

export function actionDeedReward(baseLemons: number, effects: Record<string, unknown>, goodDeedCount: number) {
  const isGoodDeed = effects.isGoodDeedOpportunity === true && effects.isGoodDeedOpportunityOnCompletion !== true;
  return {
    lemons: baseLemons * (isGoodDeed ? getGoodDeedMultiplier(goodDeedCount) : 1),
    goodDeeds: isGoodDeed ? 1 : 0,
  };
}

export async function rewardCompletedAdoption(tx: Prisma.TransactionClient, sessionId: string, playerId: string, childAge: number) {
  const action = await tx.action.findUnique({ where: { name: 'Apply to Adopt Child' }, select: { effects: true } });
  const effects = action?.effects as {
    isGoodDeedOpportunityOnCompletion?: boolean;
    lemonsByChildAge?: { minAge: number; maxAge: number; lemons: number }[];
  } | undefined;
  const base = effects?.lemonsByChildAge?.find(({ minAge, maxAge }) => childAge >= minAge && childAge <= maxAge)?.lemons;
  if (!effects?.isGoodDeedOpportunityOnCompletion || !base) return null;
  const player = await tx.player.update({ where: { id: playerId }, data: { goodDeedCount: { increment: 1 } }, select: { goodDeedCount: true } });
  const lemons = base * getGoodDeedMultiplier(player.goodDeedCount - 1);
  await tx.player.update({ where: { id: playerId }, data: { totalLemonsEarned: { increment: lemons } } });
  const opportunity = await createActionDeedOpportunity(tx, playerId, (await tx.gameSession.findUniqueOrThrow({ where: { id: sessionId }, select: { currentYear: true } })).currentYear, 'Adopt a Child');
  return { lemons, pitcher: await adjustPitcherLemons(tx, sessionId, playerId, lemons), opportunity };
}
