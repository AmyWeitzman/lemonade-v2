import { Prisma } from '@prisma/client';
import { adjustPitcherLemons } from './pitcher';
import { applyCardEffects, broadcastCardDraw, pickOpeningCards, type CardEffects, type CardEffectTarget, type CardEligibilityPlayer, type CardRow } from './cards';
import { prisma } from './prisma';
import { moneyText } from './moneyText';
import { openingCardId, YEAR_OPENING, YEAR_OPENING_PENDING } from './yearOpening';

const include = {
  vehicleOwnerships: { where: { endAge: null }, include: { vehicle: true } },
  housingOwnerships: { where: { endAge: null }, include: { housing: true } },
  employments: { where: { isActive: true }, include: { job: true } },
  children: true, pets: true,
} satisfies Prisma.PlayerInclude;

const tradeRequirements = {
  laborIfNoMechanic: /mechanic|automotive technician/i, laborIfNoPlumber: /plumber/i,
  laborIfNoElectrician: /electrician/i, laborIfNoCarpenter: /carpenter/i,
};
const supported = new Set(['money', 'cost', 'healthTemp', 'healthPerm', 'healthTemporary', 'healthPermanent',
  'stress', 'timeBlocks', 'lemons', 'lemonsIfUnder40', 'lemonsIfOver40', 'costWithInsurance', 'costWithoutInsurance',
  'caution', 'stressTolerance', 'skills', 'traits', 'insuranceSurcharge', 'insuranceAffected', 'laborCost', 'parts',
  'laborIfHomeRepairBelow', ...Object.keys(tradeRequirements)]);

// Kept out of the weighted deck. Persisted so the normal CardEvent relation and
// walkthrough work even when the catalog is missing or has no playable cards.
const fallbackCard = {
  id: 'opening-card-fallback', name: 'A Quiet Day', description: 'You took a little time for yourself.',
  type: 'good', frequency: 1, requirements: {}, effects: { stress: -1 },
  isGoodDeedOpportunity: false, goodDeedOptions: [],
} satisfies CardRow;

// Do not deal a card with a promised consequence that the game cannot apply yet.
export function supportsOpeningEffect(card: CardRow) {
  const effects = (card.effects ?? {}) as Record<string, unknown>;
  return Object.keys(effects).length > 0 && Object.keys(effects).every((key) => supported.has(key)) &&
    (!effects.insuranceSurcharge || effects.insuranceAffected === 'auto');
}

type CardPlayer = CardEligibilityPlayer & { hasHealthInsurance: boolean; employments: { job: { title: string } }[]; spouse: unknown };

export function resolveOpeningEffect(card: CardRow, player: CardPlayer, before: CardEffectTarget) {
  const effects = (card.effects ?? {}) as CardEffects & Record<string, unknown>;
  const num = (key: string) => typeof effects[key] === 'number' ? effects[key] as number : 0;
  const insuredCost = num(player.hasHealthInsurance ? 'costWithInsurance' : 'costWithoutInsurance');
  const trade = Object.entries(tradeRequirements).find(([flag]) => effects[flag])?.[1];
  const spouseJobTitle = (player.spouse as { jobTitle?: string } | null)?.jobTitle ?? '';
  const payLabor = (!trade || ![...player.employments.map((e) => e.job.title), spouseJobTitle].some((title) => trade.test(title))) &&
    (typeof effects.laborIfHomeRepairBelow !== 'number' || (before.skills.homeRepair ?? 0) < effects.laborIfHomeRepairBelow);
  const after = applyCardEffects(before, {
    ...effects, cost: num('cost') + insuredCost + num('parts') + (payLabor ? num('laborCost') : 0) - num('money'),
    healthTemporary: effects.healthTemporary ?? num('healthTemp'), healthPermanent: effects.healthPermanent ?? num('healthPerm'),
    traits: { ...effects.traits, ...(num('caution') ? { caution: num('caution') } : {}),
      ...(num('stressTolerance') ? { stressTolerance: num('stressTolerance') } : {}) },
  });
  const lemons = num('lemons') + num(player.age < 40 ? 'lemonsIfUnder40' : 'lemonsIfOver40');
  const timeBlocksLost = Math.max(0, -num('timeBlocks'));
  const consequences: string[] = [];
  const change = (label: string, rawDelta: number, percent = false) => {
    const delta = Math.round(rawDelta * 100) / 100;
    if (delta) consequences.push(`${label} ${delta > 0 ? 'increased' : 'decreased'} by ${Math.abs(delta)}${percent ? '%' : Math.abs(delta) === 1 ? ' point' : ' points'}.`);
  };
  const money = after.money - before.money;
  if (money) consequences.push(`You ${money > 0 ? 'received' : 'paid'} $${moneyText(Math.abs(money))}.`);
  if (lemons) consequences.push(`You gained ${lemons} ${lemons === 1 ? 'lemon' : 'lemons'}.`);
  if (timeBlocksLost) consequences.push(`You lost ${timeBlocksLost} activity time ${timeBlocksLost === 1 ? 'block' : 'blocks'}.`);
  change('Health', after.health - before.health);
  change('Maximum health', after.maxHealth - before.maxHealth);
  change('Stress', after.stress - before.stress);
  if (before.autoInsuranceRate && after.autoInsuranceRate !== before.autoInsuranceRate) change('Auto insurance rate', Math.round((after.autoInsuranceRate / before.autoInsuranceRate - 1) * 100), true);
  for (const [oldValues, newValues] of [[before.skills, after.skills], [before.traits, after.traits]]) {
    for (const [key, value] of Object.entries(newValues)) {
      const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
      change(label, value - (oldValues[key] ?? 0));
    }
  }
  if (!consequences.length) consequences.push('This card did not change your stats or resources.');
  return { after, lemons, timeBlocksLost, consequences };
}

export const openingEventsWhere = (playerId: string, year: number) => ({
  playerId, year, id: { startsWith: `${openingCardId(playerId, year)}-` },
});

export async function dealOpeningCards(tx: Prisma.TransactionClient, playerId: string, sessionId: string, year: number) {
  const prefix = openingCardId(playerId, year);
  const player = await tx.player.findUniqueOrThrow({ where: { id: playerId }, include });
  if (!player.isAlive || !player.isInitialized || player.yearComplete) return [];
  // Index 0 is a stable unique key for this player's batch. The whole batch is atomic.
  if (await tx.cardEvent.findFirst({ where: openingEventsWhere(playerId, year), select: { id: true } })) return [];
  const cards = pickOpeningCards((await tx.card.findMany({ where: { id: { not: fallbackCard.id }, frequency: { gt: 0 } } })).filter(supportsOpeningEffect), player);
  if (!cards.length) {
    cards.push(await tx.card.upsert({ where: { id: fallbackCard.id }, create: fallbackCard, update: {} }));
  }
  let state: CardEffectTarget = {
    ...player, skills: player.skills as Record<string, number>, traits: player.traits as Record<string, number>,
    chronicConditionCount: (player.chronicConditions as string[]).length,
  };
  let lemons = 0;
  const events = [];
  for (const [index, card] of cards.entries()) {
    const result = resolveOpeningEffect(card, player, state);
    state = result.after;
    lemons += result.lemons;
    const id = `${prefix}-${index}`;
    await tx.cardEvent.create({ data: { id, playerId, year, cardId: card.id,
      effectsApplied: { consequences: result.consequences, timeBlocksLost: result.timeBlocksLost } } });
    events.push({ id, card });
  }
  const { money, health, maxHealth, temporaryHealthDebt, stress, autoInsuranceRate, skills, traits } = state;
  await tx.player.update({ where: { id: playerId }, data: {
    money, health, maxHealth, temporaryHealthDebt, stress, autoInsuranceRate, skills, traits,
    cardsReceivedThisYear: cards.length, totalLemonsEarned: { increment: lemons },
  } });
  const pitcher = lemons ? await adjustPitcherLemons(tx, sessionId, playerId, lemons) : undefined;
  return events.map((event, index) => ({ ...event, lemons: index === 0 ? lemons : 0, pitcher: index === 0 ? pitcher : undefined }));
}

async function openingTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    } catch (error) {
      // Concurrent recovery may create the same deterministic event or fallback card.
      if (attempt >= 2 || !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          !['P2034', 'P2002'].includes(error.code)) throw error;
    }
  }
}

export async function backfillFirstYearOpening(playerId: string, sessionId: string) {
  if (await prisma.cardEvent.findFirst({ where: openingEventsWhere(playerId, 0), select: { id: true } })) return [];
  return openingTransaction(async (tx) => {
    const session = await tx.gameSession.findUniqueOrThrow({ where: { id: sessionId }, select: { currentYear: true, status: true } });
    if (session.currentYear !== 0 || session.status === 'ended') return [];
    return dealOpeningCards(tx, playerId, sessionId, 0);
  });
}

export const pendingYearOpeningWhere = (sessionId: string, year: number) => ({
  player: { gameSessionId: sessionId }, category: YEAR_OPENING_PENDING, message: String(year),
});

/** A failed deal rolls back the entire batch, leaving the same year pending for the next request. */
export async function finishPendingYearOpening(io: Parameters<typeof broadcastCardDraw>[0], sessionId: string, year: number) {
  const where = pendingYearOpeningWhere(sessionId, year);
  const result = await openingTransaction(async (tx) => {
    const pending = await tx.notification.findMany({ where, select: { id: true, playerId: true }, orderBy: { playerId: 'asc' } });
    if (!pending.length) return null;
    const session = await tx.gameSession.findUniqueOrThrow({ where: { id: sessionId }, select: { currentYear: true, status: true } });
    if (session.currentYear !== year || session.status === 'ended') return null;
    const deals = [];
    for (const { playerId } of pending) {
      deals.push({ playerId, cards: await dealOpeningCards(tx, playerId, sessionId, year) });
    }
    await tx.notification.updateMany({ where: { id: { in: pending.map(({ id }) => id) } }, data: { category: YEAR_OPENING } });
    const players = await tx.player.findMany({
      where: { gameSessionId: sessionId, isAlive: true },
      select: { id: true, age: true, health: true, maxHealth: true, stress: true, isAlive: true, isRetired: true,
        yearComplete: true, totalLemonsEarned: true, money: true },
    });
    return { deals, players };
  });
  if (!result) return;

  for (const { playerId, cards } of result.deals) broadcastOpeningCards(io, sessionId, playerId, cards);
  const room = io.to(`game:${sessionId}`);
  room.emit('yearStarted', { year, gameSessionId: sessionId,
    playerAges: Object.fromEntries(result.players.map(({ id, age }) => [id, age])) });
  for (const { id, ...changes } of result.players) room.emit('playerStateChanged', { playerId: id, changes });
}

export function broadcastOpeningCards(io: Parameters<typeof broadcastCardDraw>[0], sessionId: string, playerId: string,
  events: Awaited<ReturnType<typeof dealOpeningCards>>) {
  for (const { id, card, lemons, pitcher } of events) {
    broadcastCardDraw(io, sessionId, playerId, id, card);
    if (pitcher) io.to(`game:${sessionId}`).emit('lemonAdded', {
      playerId, lemonsAdded: lemons, totalLemons: pitcher.pitcherCurrentLemons, pitcherGoal: pitcher.pitcherYearlyGoal,
    });
  }
}
