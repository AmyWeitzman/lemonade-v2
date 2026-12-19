import { Router } from 'express';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authorize } from '../middleware/authorize';
import { validatePlayerAlive } from '../middleware/validatePlayerAlive';
import { getIO } from '../socket';
import { ANNUAL_GOOD_DEED_OPTIONS, applyCardEffects, getBadDeedMultiplier, getGoodDeedMultiplier, type CardEffects } from '../lib/cards';
import { getActionTimeBudget } from '../lib/actionTimeBudget';
import { cardDeedOptions, readGoodDeedResponses } from '../lib/goodDeeds';
import { adjustPitcherLemons } from '../lib/pitcher';
import { discretionaryActivityBlocks, getHouseholdVehicles, getRequiredActions } from '../lib/actionRequirements';
import { YEAR_OPENING, YEAR_OPENING_PENDING, YEAR_OPENING_SEEN, annualDeedAmounts, isReminder, consolidateReminders } from '../lib/yearOpening';
import { backfillFirstYearOpening, broadcastOpeningCards, finishPendingYearOpening, openingEventsWhere, pendingYearOpeningWhere } from '../lib/openingCards';

const router = Router();
const sessionSchema = z.object({ gameSessionId: z.string().min(1) });
const yearSchema = sessionSchema.extend({ year: z.number().int() });
const selectSchema = yearSchema.extend({ option: z.enum(ANNUAL_GOOD_DEED_OPTIONS).nullable() });
const respondSchema = sessionSchema.extend({ accepted: z.boolean(), optionIndex: z.number().int().nonnegative().optional() });
const workLocation = { chosenLocation: true, isActive: true } as const;
const sourceInclude = { employments: { where: { isActive: true }, select: workLocation } } as const;

class DeedError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function sendError(res: Response, err: unknown) {
  if (err instanceof DeedError) { res.status(err.status).json({ error: err.message }); return; }
  console.error('[cards]', err);
  res.status(500).json({ error: 'Internal server error' });
}

async function deedTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2034') throw err;
      if (attempt >= 2) throw new DeedError(409, 'The game state changed. Please try again.');
    }
  }
}

async function getDeedPlayer(db: Prisma.TransactionClient, req: Request, gameSessionId: string) {
  const player = await db.player.findUnique({
    where: { userId_gameSessionId: { userId: req.user!.userId, gameSessionId } },
    include: {
      gameSession: { select: { currentYear: true, status: true } },
      employments: { where: { isActive: true }, include: { job: true } },
      educations: { where: { isActive: true } },
      housingOwnerships: { where: { endAge: null }, include: { housing: true } },
      vehicleOwnerships: { where: { endAge: null }, include: { vehicle: true } },
      children: true,
      pets: true,
    },
  });
  if (!player) throw new DeedError(404, 'Player not found in this session.');
  return player;
}

function deedRequiredActions(player: Awaited<ReturnType<typeof getDeedPlayer>>, year: number) {
  const home = player.housingOwnerships[0]?.housing;
  return getRequiredActions({ currentYear: year, age: player.age, player, household: player,
    activeHousingType: home?.type ?? null, activeHousingLimits: home,
    parentMaxAge: (player.parentContributions as { maxParentAge?: number | null } | null)?.maxParentAge,
    couchSurfYearsUsed: player.couchSurfYearsUsed, householdVehicles: getHouseholdVehicles(player),
    hasVehicle: player.vehicleOwnerships.some((vehicle) => !vehicle.isSpouseVehicle) });
}

function canDoDeeds(player: Awaited<ReturnType<typeof getDeedPlayer>>) {
  // Profile confirmation unlocks play even in a session still labeled waiting.
  return player.isAlive && player.isInitialized && !player.yearComplete && player.gameSession.status !== 'ended';
}

function annualMarker(playerId: string, year: number) {
  return { playerId, category: 'annual_good_deed', message: String(year) };
}

function openingMarker(playerId: string, year: number, category = YEAR_OPENING) {
  return { playerId, category, message: String(year) };
}

router.get('/good-deed/options', authorize, async (req, res) => {
  try {
    const input = sessionSchema.safeParse(req.query);
    if (!input.success) throw new DeedError(400, 'gameSessionId is required.');
    const { gameSessionId } = input.data;
    let player = await getDeedPlayer(prisma, req, gameSessionId);
    let { currentYear: year } = player.gameSession;
    if (canDoDeeds(player)) {
      if (year === 0 && !await prisma.notification.findFirst({ where: openingMarker(player.id, year, YEAR_OPENING_SEEN), select: { id: true } })) {
        const cards = await backfillFirstYearOpening(player.id, gameSessionId);
        if (cards.length) {
          broadcastOpeningCards(getIO(), gameSessionId, player.id, cards);
          player = await getDeedPlayer(prisma, req, gameSessionId);
        }
      } else if (year !== 0 && await prisma.notification.findFirst({ where: pendingYearOpeningWhere(gameSessionId, year), select: { id: true } })) {
        await finishPendingYearOpening(getIO(), gameSessionId, year);
        player = await getDeedPlayer(prisma, req, gameSessionId);
      }
      year = player.gameSession.currentYear;
    }
    const goodReward = 2 * getGoodDeedMultiplier(player.goodDeedCount);
    const declinePenalty = getBadDeedMultiplier(player.badDeedCount);
    if (!canDoDeeds(player)) { res.json({ year, walkthrough: null, opportunities: [], actionReminders: [] }); return; }

    const [selection, events, opening, seen] = await Promise.all([
      prisma.notification.findFirst({ where: annualMarker(player.id, year), select: { title: true } }),
      prisma.cardEvent.findMany({
        where: { year, playerId: { not: player.id }, player: { gameSessionId }, card: { isGoodDeedOpportunity: true } },
        include: { card: true, player: { include: sourceInclude } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      prisma.notification.findFirst({ where: openingMarker(player.id, year) }),
      prisma.notification.findFirst({ where: openingMarker(player.id, year, YEAR_OPENING_SEEN), select: { id: true } }),
    ]);
    const pending = events.filter((event) => !readGoodDeedResponses(event.goodDeedResponses).some((response) => response.playerId === player.id));
    const required = deedRequiredActions(player, year);
    const available = pending.length ? discretionaryActivityBlocks(await getActionTimeBudget(player, year), required) : 0;
    const actionReminders = [
      ...required.map(({ actionName, reason }) => ({ title: actionName, message: reason, actionRequired: true })),
      ...(player.age === 45 && player.maritalStatus === 'married' ? [{ title: 'Last chance to try for a child', message: 'Age 45 is the last age at which you can try for a child.', actionRequired: false }] : []),
    ];
    let walkthrough = null;
    if ((opening || year === 0) && !seen) {
      const [announcements, reminders, openingCards] = await Promise.all([
        opening?.actionUrl ? prisma.notification.findMany({
          where: { playerId: player.id, category: { notIn: [YEAR_OPENING, YEAR_OPENING_PENDING, YEAR_OPENING_SEEN, 'annual_good_deed'] },
            createdAt: { gte: new Date(opening.actionUrl), lte: opening.createdAt } },
          orderBy: { createdAt: 'asc' },
        }) : [],
        prisma.notification.findMany({ where: { playerId: player.id, dismissedAt: null }, orderBy: { createdAt: 'desc' } }),
        prisma.cardEvent.findMany({ where: openingEventsWhere(player.id, year),
          include: { card: true }, orderBy: { id: 'asc' } }),
      ]);
      const display = ({ title, message }: { title: string; message: string }) => ({ title, message });
      walkthrough = {
        name: player.name, age: player.age, deedChosen: !!selection,
        savedChoice: selection?.title === 'Annual Good Deed Completed' ? null : selection?.title ?? null,
        options: ANNUAL_GOOD_DEED_OPTIONS, ...annualDeedAmounts(player.goodDeedCount, player.badDeedCount, player.totalLemonsEarned),
        announcements: announcements.filter((notice) => !isReminder(notice)).map(display),
        cards: openingCards.map(({ card, effectsApplied }) => ({ name: card.name, description: card.description,
          consequences: (effectsApplied as { consequences: string[] }).consequences })),
        reminders: consolidateReminders([
          ...actionReminders.map(display),
          ...reminders.filter(isReminder).map(display),
        ]),
      };
    }
    res.json({
      year, walkthrough, actionReminders,
      opportunities: pending.map((event) => ({
        id: event.id, cardName: event.card.name, playerName: event.player.name, goodReward, declinePenalty,
        options: cardDeedOptions(event.card.goodDeedOptions, player, event.player, available),
      })),
    });
  } catch (err) { sendError(res, err); }
});

function broadcastDeed(sessionId: string, player: { id: string; money: number; totalLemonsEarned: number }, delta: number,
  pitcher?: { pitcherCurrentLemons: number; pitcherYearlyGoal: number }) {
  const io = getIO();
  if (pitcher) io.to(`game:${sessionId}`).emit(delta > 0 ? 'lemonAdded' : 'lemonRemoved', {
    playerId: player.id, lemonsAdded: delta, totalLemons: pitcher.pitcherCurrentLemons, pitcherGoal: pitcher.pitcherYearlyGoal,
  });
  io.to(`game:${sessionId}`).emit('playerStateChanged', {
    playerId: player.id, changes: { totalLemonsEarned: player.totalLemonsEarned, money: player.money },
  });
}

router.post('/good-deed/select', authorize, async (req, res) => {
  try {
    const input = selectSchema.safeParse(req.body);
    if (!input.success) throw new DeedError(400, 'Choose a deed or select None.');
    const { gameSessionId, option, year } = input.data;
    const result = await deedTransaction(async (tx) => {
      const player = await getDeedPlayer(tx, req, gameSessionId);
      if (!canDoDeeds(player) || year !== player.gameSession.currentYear) throw new DeedError(409, 'This annual deed is no longer available.');
      if (year !== 0 && !await tx.notification.findFirst({ where: openingMarker(player.id, year) })) {
        throw new DeedError(409, 'The birthday walkthrough is not ready yet.');
      }
      const marker = annualMarker(player.id, year);
      if (await tx.notification.findFirst({ where: marker })) throw new DeedError(409, 'You already selected an annual deed this year.');

      const amounts = annualDeedAmounts(player.goodDeedCount, player.badDeedCount, player.totalLemonsEarned);
      const multiplier = option === null ? amounts.badMultiplier : amounts.goodMultiplier;
      const lemonsEarned = option === null ? -amounts.loss : amounts.reward;
      const updated = await tx.player.update({ where: { id: player.id }, data: {
        totalLemonsEarned: { increment: lemonsEarned }, goodDeedCount: { increment: Number(option !== null) },
        badDeedCount: { increment: Number(option === null) },
      } });
      await tx.notification.create({ data: {
        ...marker, type: option === null ? 'info' : 'success', title: option ?? 'None',
        persistent: false, dismissible: false, actionRequired: false, dismissedAt: new Date(),
      } });
      const pitcher = lemonsEarned !== 0 ? await adjustPitcherLemons(tx, gameSessionId, player.id, lemonsEarned) : undefined;
      return { updated, pitcher, multiplier, lemonsEarned };
    });
    broadcastDeed(gameSessionId, result.updated, result.lemonsEarned, result.pitcher);
    res.json({ option, lemonsEarned: result.lemonsEarned, multiplier: result.multiplier,
      newGoodDeedCount: result.updated.goodDeedCount, newTotalLemonsEarned: result.updated.totalLemonsEarned,
      money: result.updated.money, pitcherLemons: result.pitcher?.pitcherCurrentLemons, pitcherGoal: result.pitcher?.pitcherYearlyGoal });
  } catch (err) { sendError(res, err); }
});

router.post('/good-deed/finish-opening', authorize, async (req, res) => {
  try {
    const input = yearSchema.safeParse(req.body);
    if (!input.success) throw new DeedError(400, 'Invalid walkthrough.');
    const { gameSessionId, year } = input.data;
    const player = await getDeedPlayer(prisma, req, gameSessionId);
    if (!canDoDeeds(player) || year !== player.gameSession.currentYear ||
        !await prisma.notification.findFirst({ where: annualMarker(player.id, year) })) {
      throw new DeedError(409, 'Finish choosing your deed before closing the walkthrough.');
    }
    const id = `opening-seen-${player.id}-${year}`;
    await prisma.notification.upsert({ where: { id }, update: {}, create: {
      id, ...openingMarker(player.id, year, YEAR_OPENING_SEEN), type: 'info', title: 'Walkthrough completed', dismissedAt: new Date(), dismissible: false,
    } });
    res.status(204).end();
  } catch (err) { sendError(res, err); }
});

router.post('/:cardEventId/respond', authorize, async (req, res) => {
  try {
    const input = respondSchema.safeParse(req.body);
    if (!input.success) throw new DeedError(400, 'Provide a game and a valid deed response.');
    const { gameSessionId, accepted, optionIndex } = input.data;
    const result = await deedTransaction(async (tx) => {
      const player = await getDeedPlayer(tx, req, gameSessionId);
      if (!canDoDeeds(player)) throw new DeedError(409, 'You can only respond during your active year.');
      const event = await tx.cardEvent.findFirst({
        where: { id: req.params.cardEventId, year: player.gameSession.currentYear, playerId: { not: player.id },
          player: { gameSessionId }, card: { isGoodDeedOpportunity: true } },
        include: { card: true, player: { include: sourceInclude } },
      });
      if (!event) throw new DeedError(404, 'Good deed opportunity not found.');
      const responses = readGoodDeedResponses(event.goodDeedResponses);
      if (responses.some((response) => response.playerId === player.id)) throw new DeedError(409, 'You already responded to this deed.');

      let cost = 0;
      let timeBlocks = 0;
      if (accepted) {
        const budget = await getActionTimeBudget(player, event.year, tx);
         const chosen = cardDeedOptions(event.card.goodDeedOptions, player, event.player,
           discretionaryActivityBlocks(budget, deedRequiredActions(player, event.year)))
          .find((option) => option.index === optionIndex);
        if (!chosen || chosen.unavailableReason) throw new DeedError(400, chosen?.unavailableReason ?? 'Choose an available deed for this card.');
        ({ cost, timeBlocks } = chosen);
      }

      const multiplier = accepted ? getGoodDeedMultiplier(player.goodDeedCount) : getBadDeedMultiplier(player.badDeedCount);
      const delta = accepted ? 2 * multiplier : -Math.min(multiplier, player.totalLemonsEarned);
      const updated = await tx.player.update({ where: { id: player.id }, data: {
        money: { decrement: cost }, totalLemonsEarned: { increment: delta },
        goodDeedCount: { increment: accepted ? 1 : 0 }, badDeedCount: { increment: accepted ? 0 : 1 },
      } });
      const response = accepted ? { playerId: player.id, accepted, optionIndex: optionIndex!, timeBlocks } : { playerId: player.id, accepted };
      await tx.cardEvent.update({ where: { id: event.id }, data: { goodDeedResponses: [...responses.map((r) => ({ ...r })), response] } });
      const pitcher = delta !== 0 ? await adjustPitcherLemons(tx, gameSessionId, player.id, delta) : undefined;
      return { updated, pitcher, multiplier, delta };
    });
    broadcastDeed(gameSessionId, result.updated, result.delta, result.pitcher);
    res.json({ accepted, lemonDelta: result.delta, multiplierUsed: result.multiplier, money: result.updated.money,
      newTotalLemonsEarned: result.updated.totalLemonsEarned, goodDeedCount: result.updated.goodDeedCount, badDeedCount: result.updated.badDeedCount,
      pitcherLemons: result.pitcher?.pitcherCurrentLemons, pitcherGoal: result.pitcher?.pitcherYearlyGoal });
  } catch (err) { sendError(res, err); }
});

router.post('/:cardEventId/apply-effects', authorize, validatePlayerAlive, async (req, res) => {
  try {
    const input = sessionSchema.safeParse(req.body);
    if (!input.success) throw new DeedError(400, 'gameSessionId is required.');
    const { gameSessionId } = input.data;
    const player = await getDeedPlayer(prisma, req, gameSessionId);
    const event = await prisma.cardEvent.findUnique({ where: { id: req.params.cardEventId }, include: { card: true } });
    if (!event || event.playerId !== player.id) throw new DeedError(404, 'Card event not found.');
    if ((event.effectsApplied as { consequences?: unknown })?.consequences) throw new DeedError(409, 'Opening card effects have already been applied.');
    const effects = (event.card.effects ?? {}) as CardEffects;
    const state = applyCardEffects({
      money: player.money, health: player.health, maxHealth: player.maxHealth, stress: player.stress,
      autoInsuranceRate: player.autoInsuranceRate, temporaryHealthDebt: 0,
      skills: player.skills as Record<string, number>, traits: player.traits as Record<string, number>,
      chronicConditionCount: (player.chronicConditions as string[]).length,
    }, effects);
    const { money, health, maxHealth, stress, autoInsuranceRate, skills, traits } = state;
    const updatedState = { money, health, maxHealth, stress, autoInsuranceRate, skills, traits };
    await prisma.player.update({ where: { id: player.id }, data: updatedState });
    getIO().to(`game:${gameSessionId}`).emit('playerStateChanged', { playerId: player.id, changes: { money, health, maxHealth, stress } });
    res.json({ effectsApplied: effects, updatedState, isGoodDeedOpportunity: event.card.isGoodDeedOpportunity });
  } catch (err) { sendError(res, err); }
});

export default router;
