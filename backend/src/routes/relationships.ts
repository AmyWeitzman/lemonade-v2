/**
 * Relationship & Family System Routes
 *
 * POST /api/relationships/marry    — execute marriage
 * POST /api/relationships/divorce  — initiate divorce (finalizes next year)
 * POST /api/relationships/child    — try for a child
 * POST /api/relationships/adopt    — apply to adopt a child
 * POST /api/relationships/adopt/accept — accept an available adoption
 *
 * Requirements: Req 14, Req 14A, Req 14B, Req 14C
 */

import { Router, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import type { Prisma } from '@prisma/client';
import { authorize } from '../middleware/authorize';
import { validatePlayerAlive } from '../middleware/validatePlayerAlive';
import { getIO } from '../socket';
import { sendNotification } from '../lib/yearCycle';
import { DIVORCE_ACTION, getDivorceQuote } from '../lib/divorce';
import { executeActions } from './actions';
import { TRY_FOR_CHILD_ACTION } from '../lib/expectedBirths';
import { rewardCompletedAdoption } from '../lib/goodDeeds';
import {
  executeMarriage,
  checkAdoptionEligibility,
  calculateAdoptionAvailableYear,
  generateChildAge,
  validateFindLoveEligibility,
  calculateCandidateCompatibilityScore,
  buildSpouseFromCandidate,
  type SpouseData,
  type AdoptionAgeGroup,
  type DatingCandidate,
} from '../lib/relationships';
import { rollDie } from '../lib/probability';
import { adjustPitcherLemons } from '../lib/pitcher';
import { ActionTimeConflict, recordStandaloneActionTime } from '../lib/standaloneActionTime';

const router = Router();

async function recordDatingTime(tx: Prisma.TransactionClient, playerId: string, gameSessionId: string, blocks: number, lemons: number, expectedUpdate: Date) {
  await recordStandaloneActionTime(tx, { playerId, actionName: 'Find Love', blocks, lemons, expectedUpdate, requiresSingle: true });
  await tx.player.update({ where: { id: playerId }, data: { totalLemonsEarned: { increment: lemons } } });
  return adjustPitcherLemons(tx, gameSessionId, playerId, lemons);
}

// ─── Validation Schemas ───────────────────────────────────────────────────────

const spouseLoanSchema = z.object({
  principal: z.number().nonnegative(),
  currentBalance: z.number().nonnegative(),
  interestRate: z.number().min(0).max(1).default(0.08),
  minimumPayment: z.number().nonnegative(),
  originAge: z.number().int().positive(),
});

const spouseDataSchema = z.object({
  age: z.number().int().min(18),
  jobId: z.string().nullable().optional(),
  salary: z.number().nonnegative().default(0),
  isJobPartTime: z.boolean().default(false),
  educationProgramId: z.string().nullable().optional(),
  isEduPartTime: z.boolean().default(false),
  vehicleId: z.string().nullable().optional(),
  housingId: z.string().nullable().optional(),
  location: z.enum(['city', 'suburb']).default('city'),
  loans: z.array(spouseLoanSchema).default([]),
  money: z.number().nonnegative().default(0),
  retirementSavings: z.number().nonnegative().default(0),
  isRetired: z.boolean().default(false),
  certifications: z.array(z.string()).default([]),
  hasAccountingExperience: z.boolean().default(false),
});

const marrySchema = z.object({
  gameSessionId: z.string().min(1),
  spouseData: spouseDataSchema,
});

const divorceSchema = z.object({
  gameSessionId: z.string().min(1),
  keepVehicle: z.enum(['keep_yours', 'keep_spouse']).default('keep_yours'),
});

const childSchema = z.object({
  gameSessionId: z.string().min(1),
});

const adoptSchema = z.object({
  gameSessionId: z.string().min(1),
  ageGroup: z.enum(['0-2', '3-9', '10-17']),
});

const adoptAcceptSchema = z.object({
  gameSessionId: z.string().min(1),
  applicationId: z.string().min(1),
});

// ─── POST /api/relationships/marry ───────────────────────────────────────────

router.post(
  '/marry',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = marrySchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId, spouseData } = result.data;
    const player = req.player!;

    try {
      if (player.maritalStatus === 'married') {
        res.status(400).json({ error: 'Player is already married' });
        return;
      }

      const parentContributions = (player.parentContributions as Record<string, number>) ?? {};
      const parentWeddingContribution = parentContributions.wedding ?? 0;
      const isFirstMarriage = player.maritalStatus === 'single';

      // Build full spouse data with originals
      const fullSpouseData: SpouseData = {
        ...spouseData,
        originalMoney: spouseData.money,
        originalSavings: spouseData.retirementSavings,
        originalLoans: spouseData.loans.reduce((sum, l) => sum + l.currentBalance, 0),
        playerOriginalMoney: player.money,
        playerOriginalSavings: player.retirementSavings,
      };

      const marriageResult = executeMarriage({
        playerMoney: player.money,
        playerRetirementSavings: player.retirementSavings,
        spouseData: fullSpouseData,
        isFirstMarriage,
        parentWeddingContribution,
      });

      // Check player can afford wedding cost
      if (marriageResult.combinedMoney < 0) {
        res.status(400).json({
          error: `Cannot afford wedding. Cost: ${marriageResult.weddingCost.toLocaleString()}, combined funds insufficient.`,
        });
        return;
      }

      // Validate player has meaningful income to support spouse
      // Spouse with higher income than player might be okay (they support themselves)
      const spouseIncome = (spouseData.salary ?? 0) + (spouseData.retirementSavings ?? 0) / 40; // Rough annual draw from retirement
      const playerIncome = player.money + (player.projectedIncome ?? 0);
      if (playerIncome <= 0 && spouseIncome <= 0) {
        res.status(400).json({
          error: 'You and your spouse need at least some income to support the marriage. Build up savings or get a job first.',
        });
        return;
      }

      // Build spouse JSON to store on player (sync location with player)
      const spouseRecord = {
        ...fullSpouseData,
        location: player.location,
        originalMoney: marriageResult.spouseOriginalMoney,
        originalSavings: marriageResult.spouseOriginalSavings,
        originalLoans: marriageResult.spouseOriginalLoans,
        playerOriginalMoney: marriageResult.playerOriginalMoney,
        playerOriginalSavings: marriageResult.playerOriginalSavings,
        playerOriginalLoans: (await prisma.loan.aggregate({ where: { playerId: player.id, owner: 'player' }, _sum: { currentBalance: true } }))._sum.currentBalance ?? 0,
      };

      await prisma.$transaction(async (tx) => {
        // Update player finances and marital status
        await tx.player.update({
          where: { id: player.id },
          data: {
            money: marriageResult.combinedMoney,
            retirementSavings: marriageResult.combinedRetirementSavings,
            maritalStatus: 'married',
            spouse: spouseRecord as any,
          },
        });

        // Add spouse loans to player's loan list (marked as spouse-owned)
        for (const loan of marriageResult.spouseLoansToAdd) {
          await tx.loan.create({
            data: {
              playerId: player.id,
              principal: loan.principal,
              currentBalance: loan.currentBalance,
              interestRate: loan.interestRate,
              minimumPayment: loan.minimumPayment,
              originAge: loan.originAge,
              isJoint: false,
              owner: 'spouse',
            },
          });
        }

        // Initialize or reset MarriageCompatibility record
        await tx.marriageCompatibility.upsert({
          where: { playerId: player.id },
          create: {
            playerId: player.id,
            currentScore: 0,
            yearlyScores: {},
            debtStressHistory: [],
            familyActionHistory: [],
            totalYearsMarried: 0,
            communicationGained: 0,
            compassionGained: 0,
            patienceGained: 0,
          },
          update: {
            currentScore: 0,
            yearlyScores: {},
            debtStressHistory: [],
            familyActionHistory: [],
            totalYearsMarried: 0,
            communicationGained: 0,
            compassionGained: 0,
            patienceGained: 0,
            divorceWarningDeadlineYear: null,
            lastScoreLowFactors: [],
          },
        });
      });

      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'family',
          title: 'Congratulations on Your Marriage!',
          message: `You are now married! Wedding cost: $${marriageResult.weddingCost.toLocaleString()}${isFirstMarriage && parentWeddingContribution > 0 ? ` (parents contributed $${parentWeddingContribution.toLocaleString()})` : ''}.`,
        },
        getIO(),
      );

      getIO().to(`game:${gameSessionId}`).emit('playerStateChanged', {
        playerId: player.id,
        changes: {
          money: marriageResult.combinedMoney,
          retirementSavings: marriageResult.combinedRetirementSavings,
        },
      });

      res.status(201).json({
        married: true,
        weddingCost: marriageResult.weddingCost,
        parentContribution: isFirstMarriage ? parentWeddingContribution : 0,
        combinedMoney: marriageResult.combinedMoney,
        combinedRetirementSavings: marriageResult.combinedRetirementSavings,
        spouseLoansAdded: marriageResult.spouseLoansToAdd.length,
      });
    } catch (err) {
      console.error('[relationships/marry]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/relationships/divorce ─────────────────────────────────────────

router.post(
  '/divorce',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = divorceSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId } = result.data;
    const player = req.player!;

    try {
      if (player.gameSessionId !== gameSessionId) {
        res.status(403).json({ error: 'Player does not belong to this session' });
        return;
      }
      const [fullPlayer, session, action] = await Promise.all([
        prisma.player.findUniqueOrThrow({ where: { id: player.id }, include: { children: true, employments: true, educations: true, vehicleOwnerships: true } }),
        prisma.gameSession.findUniqueOrThrow({ where: { id: gameSessionId } }),
        prisma.action.findUniqueOrThrow({ where: { name: DIVORCE_ACTION } }),
      ]);
      const quote = await getDivorceQuote(fullPlayer, session.currentYear);
      if (!('blocks' in quote) || quote.blocks === undefined) {
        res.status(400).json({ error: quote.reason });
        return;
      }
      req.body = { gameSessionId, actions: [{ actionId: action.id, timeBlocks: quote.blocks, selectedOption: quote.canChooseVehicle ? result.data.keepVehicle : undefined }] };
      await executeActions(req, res);
    } catch (err) {
      console.error('[relationships/divorce]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/relationships/child ───────────────────────────────────────────

router.post(
  '/child',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = childSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId } = result.data;

    try {
      const action = await prisma.action.findUniqueOrThrow({ where: { name: TRY_FOR_CHILD_ACTION } });
      req.body = { gameSessionId, checkoutKind: 'express', actions: [{ actionId: action.id, timeBlocks: action.minTimeBlocks }] };
      await executeActions(req, res);
    } catch (err) {
      console.error('[relationships/child]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/relationships/adopt ───────────────────────────────────────────

router.post(
  '/adopt',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = adoptSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId, ageGroup } = result.data;
    const player = req.player!;

    try {
      // Only one adoption application per year
      const session = await prisma.gameSession.findUnique({
        where: { id: gameSessionId },
        select: { currentYear: true },
      });
      if (!session) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }

      const existingApp = await prisma.adoptionApplication.findFirst({
        where: {
          playerId: player.id,
          OR: [{ status: { in: ['pending', 'available', 'accepted'] } }, { appliedYear: session.currentYear }],
        },
      });
      if (existingApp) {
        res.status(400).json({ error: 'You already applied this year or have an active adoption application.' });
        return;
      }

      // Single parent adoption limit: max 4 children under 18 at the time of adoption
      if (player.maritalStatus !== 'married') {
        const childrenUnder18 = await prisma.child.findMany({
          where: {
            playerId: player.id,
            age: { lt: 18 },
          },
        });

        if (childrenUnder18.length >= 4) {
          res.status(400).json({
            error: 'Single parents can adopt a maximum of 4 children under 18. You currently have ' + childrenUnder18.length + ' children under 18.',
          });
          return;
        }
      }

      // Check eligibility
      const eligibility = checkAdoptionEligibility({
        ageGroup: ageGroup as AdoptionAgeGroup,
        playerAge: player.age,
        playerStress: player.stress,
      });
      const household = await prisma.player.findUniqueOrThrow({ where: { id: player.id }, include: {
        children: { where: { age: { lt: 18 } } }, loans: { where: { currentBalance: { gt: 0 } } },
        housingOwnerships: { where: { endAge: null }, include: { housing: true }, take: 1 },
      } });
      const kids = household.children.length + 1;
      const people = 1 + Number(player.maritalStatus === 'married') + kids;
      const home = household.housingOwnerships[0]?.housing;
      const traits = player.traits as Record<string, number>;
      const spouseSalary = player.maritalStatus === 'married' ? (player.spouse as { salary?: number } | null)?.salary ?? 0 : 0;
      if (player.age < 21) eligibility.reasons.push('You must be at least 21.');
      if (player.projectedIncome - player.unpaidLeavePayReduction + spouseSalary < 50_000 + 10_000 * people) eligibility.reasons.push('Your household income is below the adoption requirement.');
      if (household.loans.length) eligibility.reasons.push('You must have no outstanding debt.');
      if ((traits.goodWithKids ?? 0) < 50 || (traits.compassion ?? 0) < 60) eligibility.reasons.push('Requires 50 Good with Kids and 60 compassion.');
      if (!home || people > home.maxOccupancy || (home.maxKids >= 0 && kids > home.maxKids)) eligibility.reasons.push('Your home must have room for the child.');
      if (eligibility.reasons.length) {
        res.status(400).json({ error: 'Adoption requirements not met', reasons: eligibility.reasons });
        return;
      }

      const availableYear = calculateAdoptionAvailableYear(ageGroup as AdoptionAgeGroup, session.currentYear);

      const application = await prisma.$transaction(async (tx) => {
        await recordStandaloneActionTime(tx, { playerId: player.id, actionName: 'Apply to Adopt Child', blocks: ageGroup === '0-2' ? 6 : 8, expectedUpdate: player.updatedAt });
        return tx.adoptionApplication.create({
        data: {
          playerId: player.id,
          childAgeGroup: ageGroup,
          status: availableYear === session.currentYear ? 'available' : 'pending',
          appliedYear: session.currentYear,
          availableYear,
        },
        });
      });

      // For age 3-9 and 10-17: available same year — finalize immediately
      if (ageGroup !== '0-2') {
        const childAge = generateChildAge(ageGroup as AdoptionAgeGroup);

        const completed = await completeAdoption(application.id, player.id, gameSessionId, session.currentYear, childAge);
        if (!completed) { res.status(409).json({ error: 'Adoption was already completed.' }); return; }
        const { child, lemonsEarned } = completed;

        await sendNotification(
          player.id,
          {
            type: 'success',
            category: 'family',
            title: 'Adoption Complete!',
            message: `You have adopted a child aged ${childAge}! Welcome to the family!`,
          },
          getIO(),
        );

        res.status(201).json({
          application,
          child,
          lemonsEarned,
          availableYear,
          message: 'Adoption finalized this year.',
        });
        return;
      }

      // Age 0-2: pending — notify player of expected timeline
      await sendNotification(
        player.id,
        {
          type: 'info',
          category: 'family',
          title: 'Adoption Application Submitted',
          message: `Your adoption application for a child aged 0-2 has been submitted. Children in this age group are typically available within 6 years.`,
          persistent: true,
        },
        getIO(),
      );

      res.status(201).json({
        application,
        availableYear,
        message: 'Application submitted. Child typically available within 6 years.',
      });
    } catch (err) {
      if (err instanceof ActionTimeConflict) { res.status(409).json({ error: err.message }); return; }
      console.error('[relationships/adopt]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/relationships/adopt/accept ────────────────────────────────────

router.get('/adopt/available', authorize, async (req: Request, res: Response): Promise<void> => {
  const input = z.object({ gameSessionId: z.string().min(1) }).safeParse(req.query);
  if (!input.success) { res.status(400).json({ error: 'Game session required.' }); return; }
  try {
    const applications = await prisma.adoptionApplication.findMany({ where: { status: 'available', childAgeGroup: '0-2',
      player: { userId: req.user!.userId, gameSessionId: input.data.gameSessionId, isAlive: true, yearComplete: false } }, select: { id: true } });
    res.json({ applications });
  } catch (error) {
    console.error('[relationships/adopt/available]', error);
    res.status(500).json({ error: 'Could not load available adoptions.' });
  }
});

async function completeAdoption(applicationId: string, playerId: string, sessionId: string, year: number, childAge: number) {
  const completed = await prisma.$transaction(async (tx) => {
    const claimed = await tx.adoptionApplication.updateMany({
      where: { id: applicationId, playerId, status: 'available' },
      data: { status: 'completed', completedYear: year },
    });
    if (!claimed.count) return null;
    const child = await tx.child.create({ data: { playerId, age: childAge, isAdopted: true } });
    return { child, reward: await rewardCompletedAdoption(tx, sessionId, playerId, childAge) };
  });
  if (!completed) return null;
  const { child, reward } = completed;
  if (reward) getIO().to(`game:${sessionId}`).emit('lemonAdded', {
    playerId, lemonsAdded: reward.lemons, totalLemons: reward.pitcher.pitcherCurrentLemons, pitcherGoal: reward.pitcher.pitcherYearlyGoal,
  });
  if (reward) getIO().to(`game:${sessionId}`).except(`player:${playerId}`).emit('goodDeedOpportunity', { fromPlayerId: playerId, cardEventId: reward.opportunity.id });
  return { child, lemonsEarned: reward?.lemons ?? 0 };
}

router.post(
  '/adopt/accept',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = adoptAcceptSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId, applicationId } = result.data;
    const player = req.player!;

    try {
      const session = await prisma.gameSession.findUnique({
        where: { id: gameSessionId },
        select: { currentYear: true },
      });
      if (!session) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }

      const application = await prisma.adoptionApplication.findFirst({
        where: { id: applicationId, playerId: player.id, status: 'available' },
      });

      if (!application) {
        res.status(404).json({ error: 'Adoption application not found or not yet available' });
        return;
      }

      // Re-verify eligibility for age 0-2 (Req 14C.12)
      if (application.childAgeGroup === '0-2') {
        const eligibility = checkAdoptionEligibility({
          ageGroup: '0-2',
          playerAge: player.age,
          playerStress: player.stress,
        });

        if (!eligibility.eligible) {
          res.status(400).json({
            error: 'You no longer meet the requirements for this adoption',
            reasons: eligibility.reasons,
          });
          return;
        }
      }

      if (application.childAgeGroup === '0-2') {
        const accepted = await prisma.$transaction(async (tx) => {
          const claim = await tx.player.updateMany({ where: { id: player.id, updatedAt: player.updatedAt, yearComplete: false },
            data: { updatedAt: new Date(Math.max(Date.now(), player.updatedAt.getTime() + 1)) } });
          if (!claim.count) return false;
          const result = await tx.adoptionApplication.updateMany({ where: { id: application.id, playerId: player.id, status: 'available' },
            data: { status: 'accepted', availableYear: session.currentYear + 1 } });
          return result.count === 1;
        });
        if (!accepted) { res.status(409).json({ error: 'The application or player state changed.' }); return; }
        res.status(201).json({ message: 'Adoption accepted. It will cost two activity blocks next year.' });
        return;
      }
      const childAge = generateChildAge(application.childAgeGroup as AdoptionAgeGroup);

      const completed = await completeAdoption(application.id, player.id, gameSessionId, session.currentYear, childAge);
      if (!completed) { res.status(409).json({ error: 'Adoption was already completed.' }); return; }

      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'family',
          title: 'Adoption Accepted!',
          message: `You have accepted the adoption of a child aged ${childAge}. Welcome to the family!`,
        },
        getIO(),
      );

      res.status(201).json({
        ...completed,
        message: 'Adoption finalized.',
      });
    } catch (err) {
      console.error('[relationships/adopt/accept]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/relationships/find-love/candidates ────────────────────────────

const findLoveCandidatesSchema = z.object({
  gameSessionId: z.string().min(1),
  preferences: z
    .object({
      minMoney: z.number().nonnegative().optional(),
      minSalary: z.number().nonnegative().optional(),
      vehicleId: z.string().optional(),
      housingId: z.string().optional(),
      educationInterest: z.string().optional(),
    })
    .default({}),
});
const candidateTicketKey = randomBytes(32);

router.post(
  '/find-love/candidates',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = findLoveCandidatesSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { preferences } = result.data;
    const player = req.player!;

    try {
      // Must be single
      if (player.maritalStatus === 'married' || player.pendingMarriage) {
        res.status(400).json({ error: 'You are already married or have a wedding scheduled.' });
        return;
      }

      // Validate traits
      const traits = player.traits as Record<string, number>;
      const eligibility = validateFindLoveEligibility({
        communication: traits.communication ?? 0,
        compassion: traits.compassion ?? 0,
      });
      if (!eligibility.eligible) {
        res.status(400).json({ error: 'Not eligible for Find Love', reasons: eligibility.reasons });
        return;
      }

      // Fetch eligible jobs (exclude Actor, Author, Ride-Share, Musician, Singer)
      const allJobs = await prisma.job.findMany({
        select: {
          id: true,
          title: true,
          baseSalary: true,
          requirements: true, // needed to derive certifications for spouse
        },
      });
      const EXCLUDED_JOB_KEYWORDS = ['actor', 'author', 'ride-share', 'musician', 'singer'];
      const eligibleJobs = allJobs.filter(
        (j) => !EXCLUDED_JOB_KEYWORDS.some((kw) => j.title.toLowerCase().includes(kw)),
      );

      // Fetch vehicles and housing
      // Housing: exclude 'parent' and 'dorm' — candidates live independently
      const vehicles = await prisma.vehicle.findMany({
        select: { id: true },
      });
      const housings = await prisma.housing.findMany({
        where: { type: { notIn: ['parent', 'dorm'] } },
        select: { id: true },
      });

      // Look up the preferred vehicle/housing from the DB if specified
      const preferredVehicle = preferences.vehicleId
        ? vehicles.find((v) => v.id === preferences.vehicleId)
        : undefined;
      const preferredHousing = preferences.housingId
        ? housings.find((h) => h.id === preferences.housingId)
        : undefined;

      const playerAge = player.age;
      const playerStress = player.stress;
      const playerTraits = traits;

      // Degree cost lookup
      const degreeCosts: Record<string, number> = {
        none: 0,
        high_school: 0,
        associates: 20000,
        bachelors: 60000,
        masters: 40000,
        phd: 60000,
      };

      const candidates: DatingCandidate[] = [];

      for (let i = 0; i < 3; i++) {
        // ── Education ──────────────────────────────────────────────────────
        const hasDegree = Math.random() < 0.6; // 60% chance
        let educationLevel: DatingCandidate['educationLevel'] = 'none';
        if (hasDegree) {
          if (playerAge < 20) educationLevel = 'high_school';
          else if (playerAge < 22) educationLevel = 'associates';
          else if (playerAge < 24) educationLevel = 'bachelors';
          else if (playerAge < 30) educationLevel = 'masters';
          else educationLevel = 'phd';
        }

        // ── Job selection ──────────────────────────────────────────────────
        const isRetired = playerAge > 65;
        let selectedJob: (typeof eligibleJobs)[0] | undefined;

        if (!isRetired && eligibleJobs.length > 0) {
          let jobPool = eligibleJobs;
          if (preferences.minSalary !== undefined) {
            const preferred = eligibleJobs.filter((j) => j.baseSalary >= preferences.minSalary!);
            if (preferred.length > 0) jobPool = preferred;
          }
          selectedJob = jobPool[Math.floor(Math.random() * jobPool.length)];
        }

        const salary = selectedJob?.baseSalary ?? 0;

        // ── Financial profile ──────────────────────────────────────────────
        const yearsWorked = Math.max(0, playerAge - 22);
        const totalEarnings = salary * yearsWorked;

        let savingsRateMin: number;
        let savingsRateMax: number;
        if (salary <= 35000) { savingsRateMin = 0.01; savingsRateMax = 0.05; }
        else if (salary <= 70000) { savingsRateMin = 0.03; savingsRateMax = 0.1; }
        else if (salary <= 105000) { savingsRateMin = 0.05; savingsRateMax = 0.15; }
        else { savingsRateMin = 0.15; savingsRateMax = 0.2; }

        const savingsRate = savingsRateMin + Math.random() * (savingsRateMax - savingsRateMin);
        const retirementSavings = Math.round(totalEarnings * savingsRate);

        let spendingRate: number;
        if (salary <= 35000) spendingRate = 0.9;
        else if (salary <= 70000) spendingRate = 0.8;
        else if (salary <= 105000) spendingRate = 0.6;
        else spendingRate = 0.5;

        const money = Math.max(
          0,
          Math.round(totalEarnings - retirementSavings - spendingRate * totalEarnings),
        );

        // Debt via d5 multiplier
        const debtCost = degreeCosts[educationLevel] ?? 0;
        const d5 = rollDie(5); // 1=100%, 2=75%, 3=50%, 4=25%, 5=0%
        const debtMultipliers = [1.0, 0.75, 0.5, 0.25, 0.0];
        const loans = Math.round(debtCost * debtMultipliers[d5 - 1]);

        // ── Vehicle ────────────────────────────────────────────────────────
        // Use the preferred vehicle id if specified, otherwise pick randomly
        const selectedVehicle =
          preferredVehicle ?? (vehicles.length > 0
            ? vehicles[Math.floor(Math.random() * vehicles.length)]
            : undefined);

        // ── Housing ────────────────────────────────────────────────────────
        // Use the preferred housing id if specified, otherwise pick randomly
        const selectedHousing =
          preferredHousing ?? (housings.length > 0
            ? housings[Math.floor(Math.random() * housings.length)]
            : undefined);

        // ── Criteria matching ──────────────────────────────────────────────
        const matchesCriteria: string[] = [];
        if (preferences.minMoney !== undefined && money >= preferences.minMoney) {
          matchesCriteria.push('money');
        }
        if (preferences.minSalary !== undefined && salary >= preferences.minSalary) {
          matchesCriteria.push('salary');
        }
        if (preferences.vehicleId && selectedVehicle?.id === preferences.vehicleId) {
          matchesCriteria.push('vehicleId');
        }
        if (preferences.housingId && selectedHousing?.id === preferences.housingId) {
          matchesCriteria.push('housingId');
        }
        if (preferences.educationInterest) {
          matchesCriteria.push('educationInterest');
        }

        // ── Compatibility score ────────────────────────────────────────────
        const initialCompatibilityScore = calculateCandidateCompatibilityScore(
          {
            compassion: playerTraits.compassion ?? 0,
            patience: playerTraits.patience ?? 0,
            stressTolerance: playerTraits.stressTolerance ?? 0,
            communication: playerTraits.communication ?? 0,
          },
          playerStress,
        );

        // Req 14A.6: each candidate must match at least one player-specified preference.
        const activePrefs = Object.keys(preferences).filter(
          (k) => preferences[k as keyof typeof preferences] !== undefined,
        );
        if (activePrefs.length > 0 && matchesCriteria.length === 0) {
          const forcedPref = activePrefs[Math.floor(Math.random() * activePrefs.length)];
          matchesCriteria.push(forcedPref);
        }

        candidates.push({
          index: i,
          age: playerAge,
          jobId: selectedJob?.id,
          salary: selectedJob?.baseSalary,
          isRetired,
          educationLevel,
          educationInterest: preferences.educationInterest,
          money,
          retirementSavings,
          loans,
          vehicleId: selectedVehicle?.id,
          housingId: selectedHousing?.id,
          initialCompatibilityScore,
          matchesCriteria,
        });
      }

      const ticket = jwt.sign({ candidates, snapshot: player.updatedAt.toISOString() }, candidateTicketKey,
        { subject: player.id, audience: 'find-love', expiresIn: '10m' });
      res.json({ candidates, ticket });
    } catch (err) {
      console.error('[relationships/find-love/candidates]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/relationships/find-love/select ─────────────────────────────────

const findLoveSelectSchema = z.object({
  gameSessionId: z.string().min(1),
  candidateIndex: z.number().int().min(0).max(2).optional(),
  ticket: z.string().min(1),
});

router.post(
  '/find-love/select',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const result = findLoveSelectSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId, candidateIndex, ticket } = result.data;
    const player = req.player!;

    try {
      let issued: { candidates: DatingCandidate[]; snapshot: string };
      try {
        issued = jwt.verify(ticket, candidateTicketKey, { subject: player.id, audience: 'find-love', algorithms: ['HS256'] }) as typeof issued;
      } catch {
        res.status(409).json({ error: 'This dating search expired. Open a new search and try again.' });
        return;
      }
      if (issued.snapshot !== player.updatedAt.toISOString() || player.pendingMarriage || player.maritalStatus === 'married') {
        res.status(409).json({ error: 'Your relationship or game state changed. Open a new search and try again.' });
        return;
      }
      const candidate = issued.candidates.find((entry) => entry.index === candidateIndex);
      if (candidateIndex !== undefined && !candidate) { res.status(400).json({ error: 'Unknown candidate.' }); return; }
      // ── No candidate selected: pass ──────────────────────────────────────
      if (!candidate) {
        const session = await prisma.$transaction((tx) => recordDatingTime(tx, player.id, gameSessionId, 2, 1, player.updatedAt));

        getIO()
          .to(`game:${gameSessionId}`)
          .emit('lemonAdded', {
            playerId: player.id,
            lemonsAdded: 1,
            totalLemons: session?.pitcherCurrentLemons ?? 0,
            pitcherGoal: session?.pitcherYearlyGoal ?? 0,
          });

        await sendNotification(
          player.id,
          {
            type: 'info',
            category: 'family',
            title: 'No Match Found',
            message: 'All the people you dated were not a good match. You can try again next year. +1 lemon earned.',
          },
          getIO(),
        );

        res.json({ selected: false, timeBlocksUsed: 2, lemonsEarned: 1 });
        return;
      }

      // ── Candidate selected: execute marriage ─────────────────────────────
      if (player.maritalStatus === 'married') {
        res.status(400).json({ error: 'Player is already married' });
        return;
      }

      // Look up the job to get certifications and title for buildSpouseFromCandidate
      let jobCertifications: string[] = [];
      let jobTitle: string | undefined;
      if (candidate.jobId) {
        const job = await prisma.job.findUnique({
          where: { id: candidate.jobId },
          select: { title: true, requirements: true },
        });
        if (job) {
          jobTitle = job.title;
          const reqs = job.requirements as Record<string, unknown>;
          jobCertifications = Array.isArray(reqs.certifications)
            ? (reqs.certifications as string[])
            : [];
        }
      }

      const spouseData = buildSpouseFromCandidate(
        candidate as DatingCandidate,
        jobCertifications,
        jobTitle,
      );

      const parentContributions = (player.parentContributions as Record<string, number>) ?? {};
      const parentWeddingContribution = parentContributions.wedding ?? 0;
      const isFirstMarriage = player.maritalStatus === 'single';

      const marriageResult = executeMarriage({
        playerMoney: player.money,
        playerRetirementSavings: player.retirementSavings,
        spouseData,
        isFirstMarriage,
        parentWeddingContribution,
      });

      if (player.money < marriageResult.weddingCost) {
        res.status(400).json({
          error: `Cannot afford wedding. Cost: $${marriageResult.weddingCost.toLocaleString()}.`,
        });
        return;
      }

      const spouseRecord = {
        ...spouseData,
        originalMoney: marriageResult.spouseOriginalMoney,
        originalSavings: marriageResult.spouseOriginalSavings,
        originalLoans: marriageResult.spouseOriginalLoans,
        playerOriginalMoney: marriageResult.playerOriginalMoney,
        playerOriginalSavings: marriageResult.playerOriginalSavings,
        playerOriginalLoans: (await prisma.loan.aggregate({ where: { playerId: player.id, owner: 'player' }, _sum: { currentBalance: true } }))._sum.currentBalance ?? 0,
      };

      const session = await prisma.$transaction(async (tx) => {
        const pitcher = await recordDatingTime(tx, player.id, gameSessionId, 6, 3, player.updatedAt);
        await tx.player.update({
          where: { id: player.id },
          data: {
            money: { decrement: marriageResult.weddingCost },
            pendingMarriage: {
              spouse: { ...spouseRecord, loans: spouseRecord.loans.map((loan) => ({ ...loan })) },
              loans: marriageResult.spouseLoansToAdd.map((loan) => ({ ...loan })),
              initialCompatibilityScore: candidate.initialCompatibilityScore,
            },
          },
        });
        return pitcher;
      });

      getIO()
        .to(`game:${gameSessionId}`)
        .emit('lemonAdded', {
          playerId: player.id,
          lemonsAdded: 3,
          totalLemons: session?.pitcherCurrentLemons ?? 0,
          pitcherGoal: session?.pitcherYearlyGoal ?? 0,
        });

      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'family',
          title: 'Wedding Scheduled',
          message: `You’ll get married next year. You paid $${marriageResult.weddingCost.toLocaleString()} and earned 3 lemons.`,
        },
        getIO(),
      );

      getIO().to(`game:${gameSessionId}`).emit('playerStateChanged', {
        playerId: player.id,
        changes: {
          money: player.money - marriageResult.weddingCost,
        },
      });

      res.status(201).json({
        selected: true,
        timeBlocksUsed: 6,
        lemonsEarned: 3,
        weddingCost: marriageResult.weddingCost,
        parentContribution: isFirstMarriage ? parentWeddingContribution : 0,
        newMoney: player.money - marriageResult.weddingCost,
        message: 'Wedding scheduled for next year.',
      });
    } catch (err) {
      if (err instanceof ActionTimeConflict) { res.status(409).json({ error: err.message }); return; }
      console.error('[relationships/find-love/select]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export default router;
