import { Router } from 'express';
import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authorize } from '../middleware/authorize';
import { validatePlayerAlive } from '../middleware/validatePlayerAlive';
import { getIO } from '../socket';
import { applyCardEffects, getBadDeedMultiplier, getGoodDeedMultiplier, pickAnnualGoodDeedOptions, type CardEffects } from '../lib/cards';
import { getActionTimeBudget } from '../lib/actionTimeBudget';
import { cardDeedOptions, readGoodDeedResponses } from '../lib/goodDeeds';
import { adjustPitcherLemons } from '../lib/pitcher';

const router = Router();
const sessionSchema = z.object({ gameSessionId: z.string().min(1) });
const selectSchema = sessionSchema.extend({ option: z.string().min(1), year: z.number().int() });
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
      children: true,
      pets: true,
    },
  });
  if (!player) throw new DeedError(404, 'Player not found in this session.');
  return player;
}

function canDoDeeds(player: Awaited<ReturnType<typeof getDeedPlayer>>) {
  return player.isAlive && player.isInitialized && !player.yearComplete && player.gameSession.status === 'active';
}

function annualMarker(playerId: string, year: number) {
  return { playerId, category: 'annual_good_deed', message: String(year) };
}

router.get('/good-deed/options', authorize, async (req, res) => {
  try {
    const input = sessionSchema.safeParse(req.query);
    if (!input.success) throw new DeedError(400, 'gameSessionId is required.');
    const { gameSessionId } = input.data;
    const player = await getDeedPlayer(prisma, req, gameSessionId);
    const { currentYear: year } = player.gameSession;
    const goodReward = 2 * getGoodDeedMultiplier(player.goodDeedCount);
    const declinePenalty = getBadDeedMultiplier(player.badDeedCount);
    if (!canDoDeeds(player)) { res.json({ year, options: [], opportunities: [], completed: false, goodReward }); return; }

    const [selection, events] = await Promise.all([
      prisma.notification.findFirst({ where: annualMarker(player.id, year), select: { id: true } }),
      prisma.cardEvent.findMany({
        where: { year, playerId: { not: player.id }, player: { gameSessionId }, card: { isGoodDeedOpportunity: true } },
        include: { card: true, player: { include: sourceInclude } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    const pending = events.filter((event) => !readGoodDeedResponses(event.goodDeedResponses).some((response) => response.playerId === player.id));
    const available = pending.length ? (await getActionTimeBudget(player, year)).activityBlocks : 0;
    res.json({
      year, options: pickAnnualGoodDeedOptions(gameSessionId, year), completed: !!selection, goodReward,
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
    if (!input.success) throw new DeedError(400, 'Provide a game, year, and deed option.');
    const { gameSessionId, option, year } = input.data;
    const result = await deedTransaction(async (tx) => {
      const player = await getDeedPlayer(tx, req, gameSessionId);
      if (!canDoDeeds(player) || year !== player.gameSession.currentYear) throw new DeedError(409, 'This annual deed is no longer available.');
      if (!pickAnnualGoodDeedOptions(gameSessionId, year).includes(option)) throw new DeedError(400, 'Choose one of this year’s deeds.');
      const marker = annualMarker(player.id, year);
      if (await tx.notification.findFirst({ where: marker })) throw new DeedError(409, 'You already selected an annual deed this year.');

      const multiplier = getGoodDeedMultiplier(player.goodDeedCount);
      const lemonsEarned = 2 * multiplier;
      const updated = await tx.player.update({ where: { id: player.id }, data: {
        totalLemonsEarned: { increment: lemonsEarned }, goodDeedCount: { increment: 1 },
      } });
      await tx.notification.create({ data: {
        ...marker, type: 'success', title: 'Annual Good Deed Completed', persistent: false, dismissible: false, actionRequired: false, dismissedAt: new Date(),
      } });
      const pitcher = await adjustPitcherLemons(tx, gameSessionId, player.id, lemonsEarned);
      return { updated, pitcher, multiplier, lemonsEarned };
    });
    broadcastDeed(gameSessionId, result.updated, result.lemonsEarned, result.pitcher);
    res.json({ option, lemonsEarned: result.lemonsEarned, multiplier: result.multiplier,
      newGoodDeedCount: result.updated.goodDeedCount, newTotalLemonsEarned: result.updated.totalLemonsEarned,
      money: result.updated.money, pitcherLemons: result.pitcher.pitcherCurrentLemons, pitcherGoal: result.pitcher.pitcherYearlyGoal });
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
        const chosen = cardDeedOptions(event.card.goodDeedOptions, player, event.player, budget.activityBlocks)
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
