/**
 * Employment System Routes
 *
 * GET  /api/jobs               — catalog with filters + sort
 * GET  /api/jobs/search        — search by title
 * POST /api/jobs/:id/apply     — apply for a job
 * POST /api/jobs/:id/quit      — quit a job
 *
 * Requirements: Req 11, Req 44, Req 45, Req 46, Req 47
 */

import { Router, Request, Response } from 'express';
import { annualEmploymentPay } from '../lib/actionTime';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authorize } from '../middleware/authorize';
import { validatePlayerAlive } from '../middleware/validatePlayerAlive';
import { getIO } from '../socket';
import { sendNotification } from '../lib/yearCycle';
import {
  checkJobEligibility,
  checkBikeRestriction,
  calculateProjectedIncomeAfterJobChange,
getJobBenefits,
  startingSalary,
  jobOfferChance,
  JobRow,
  PlayerForJobEligibility,
} from '../lib/jobs';
import { resetPTOOnJobChange } from '../lib/pto';
import { ActionTimeConflict, recordStandaloneActionTime } from '../lib/standaloneActionTime';
import { autoGrantFromJob } from '../lib/certifications';
import { Prisma } from '@prisma/client';

const router = Router();

// ─── Helpers ──────────────────────────────────────────────────────────────────

type FullPlayer = NonNullable<Awaited<ReturnType<typeof fetchFullPlayer>>>;

async function fetchFullPlayer(userId: string, gameSessionId: string) {
  return prisma.player.findUnique({
    where: { userId_gameSessionId: { userId, gameSessionId } },
    include: {
      gameSession: { select: { currentYear: true } },
      educations: { include: { program: true } },
      employments: { include: { job: true } },
      vehicleOwnerships: { include: { vehicle: true } },
    },
  });
}

function buildEligibilityPlayer(player: FullPlayer): PlayerForJobEligibility {
  return {
    age: player.age,
    health: player.health,
    skills: player.skills as Record<string, number>,
    traits: player.traits as Record<string, number>,
    certifications: player.certifications,
    currentYear: player.gameSession.currentYear,
    location: player.location,
    educations: player.educations.map((e) => ({
      programId: e.programId,
      isActive: e.isActive,
      graduated: e.graduated,
    })),
    employments: player.employments.map((e) => ({
      isActive: e.isActive,
      yearsOfService: e.yearsOfService,
      endAge: e.endAge,
      continuingEducationBlocks: e.continuingEducationBlocks,
      job: { title: e.job.title },
    })),
  };
}

/** Sum salary from all currently active employments */
function currentTotalSalary(player: FullPlayer): number {
  return player.employments
    .filter((e) => e.isActive)
    .reduce((sum, e) => sum + annualEmploymentPay(e.currentSalary, e.isPartTime, e.isSeasonal), 0);
}

// ─── Validation Schemas ───────────────────────────────────────────────────────

const listJobsSchema = z.object({
  gameSessionId: z.string().min(1),
  minSalary: z.coerce.number().optional(),
  minPto: z.coerce.number().optional(),
  maxTimeBlocks: z.coerce.number().optional(),
  maxStress: z.coerce.number().optional(),
  location: z.enum(['city', 'suburb', 'both']).optional(),
  requiredMajor: z.string().optional(),
  partTimeOnly: z.coerce.boolean().optional(),
  fullTimeOnly: z.coerce.boolean().optional(),
  seasonal: z.coerce.boolean().optional(),
  hasPension: z.coerce.boolean().optional(),
  hasTips: z.coerce.boolean().optional(),
  hasDiscounts: z.coerce.boolean().optional(),
  eligibleOnly: z.coerce.boolean().optional(),
  noDegreeRequired: z.coerce.boolean().optional(),
  sort: z.enum(['salary_desc', 'stress_asc', 'time_blocks_asc', 'pto_desc']).optional(),
});

const applyJobSchema = z.object({
  gameSessionId: z.string().min(1),
  partTime: z.boolean().optional().default(false),
  summerOnly: z.boolean().optional(),
  fromActions: z.boolean().optional(),
});

const quitJobSchema = z.object({
  gameSessionId: z.string().min(1),
});

// ─── GET /api/jobs ────────────────────────────────────────────────────────────

router.get('/', authorize, async (req: Request, res: Response): Promise<void> => {
  const result = listJobsSchema.safeParse(req.query);
  if (!result.success) {
    res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid query' });
    return;
  }

  const {
    gameSessionId,
    minSalary,
    minPto,
    maxTimeBlocks,
    maxStress,
    location,
    requiredMajor,
    partTimeOnly,
    fullTimeOnly,
    seasonal,
    hasPension,
    hasTips,
    hasDiscounts,
    eligibleOnly,
    noDegreeRequired,
    sort,
  } = result.data;

  try {
    const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
    if (!player) {
      res.status(404).json({ error: 'Player not found in this session' });
      return;
    }

    const allJobs = (await prisma.job.findMany()) as unknown as JobRow[];
    const eligPlayer = buildEligibilityPlayer(player);

    let jobs = allJobs;

    // ── Filters ───────────────────────────────────────────────────────────────

    if (minSalary !== undefined) {
      // Use the highest salary tier the player qualifies for (from raiseSchedule.byDegree)
      // If no byDegree, fall back to baseSalary
      const playerDegrees = new Set<string>();
      for (const edu of player.educations) {
        if (edu.graduated) {
          const progType = edu.program.type;
          if (progType === 'associates') playerDegrees.add('associates');
          if (progType === 'bachelors') { playerDegrees.add('associates'); playerDegrees.add('bachelors'); }
          if (progType === 'masters') { playerDegrees.add('associates'); playerDegrees.add('bachelors'); playerDegrees.add('masters'); }
          if (progType === 'doctorate') { playerDegrees.add('associates'); playerDegrees.add('bachelors'); playerDegrees.add('masters'); playerDegrees.add('phd'); }
        }
      }

      jobs = jobs.filter((j) => {
        const schedule = j.raiseSchedule as Record<string, unknown>;
        const byDegree = schedule.byDegree as Record<string, number> | undefined;
        if (byDegree && Object.keys(byDegree).length > 0) {
          // Find the highest salary tier the player qualifies for
          let bestSalary = j.baseSalary;
          for (const [degreeKey, salary] of Object.entries(byDegree)) {
            const normalizedKey = degreeKey === 'phd' ? 'phd' : degreeKey;
            if (playerDegrees.has(normalizedKey) && salary > bestSalary) {
              bestSalary = salary;
            }
          }
          return bestSalary >= minSalary;
        }
        return j.baseSalary >= minSalary;
      });
    }
    if (minPto !== undefined) {
      jobs = jobs.filter((j) => j.ptoTimeBlocks >= minPto);
    }
    if (maxTimeBlocks !== undefined) {
      jobs = jobs.filter((j) => j.timeBlocks <= maxTimeBlocks);
    }
    if (maxStress !== undefined) {
      jobs = jobs.filter((j) => j.stressLevel <= maxStress);
    }
    // Location filter: "city" shows city+both, "suburb" shows suburb+both, "both" shows only both, empty shows all
    if (location) {
      if (location === 'both') {
        jobs = jobs.filter((j) => j.location === 'both');
      } else {
        jobs = jobs.filter((j) => j.location === 'both' || j.location === location);
      }
    }
    // Required major filter: show jobs whose educationIds include a program with this name
    if (requiredMajor) {
      const matchingProgramIds = await prisma.educationProgram.findMany({
        where: { name: requiredMajor },
        select: { id: true },
      });
      const programIdSet = new Set(matchingProgramIds.map((p) => p.id));
      jobs = jobs.filter((j) => {
        const reqs = j.requirements as Record<string, unknown>;
        const eduIds = (reqs.educationIds ?? []) as string[];
        return eduIds.some((id) => programIdSet.has(id));
      });
    }
    if (partTimeOnly) {
      jobs = jobs.filter((j) => j.partTime);
    }
    if (fullTimeOnly) {
      jobs = jobs.filter((j) => j.fullTime);
    }
    if (seasonal !== undefined) {
      jobs = jobs.filter((j) => j.seasonal === seasonal);
    }
    if (hasPension) {
      jobs = jobs.filter((j) => j.hasPension);
    }
    // Tips filter: jobs with baseTips, incomePerTimeBlock, or tipsPerSkillAvg5pct
    if (hasTips) {
      jobs = jobs.filter((j) => {
        const b = j.benefits as Record<string, unknown>;
        return (
          (typeof b.baseTips === 'number' && b.baseTips > 0) ||
          (typeof b.incomePerTimeBlock === 'number' && b.incomePerTimeBlock > 0) ||
          (typeof b.tipsPerSkillAvg5pct === 'number' && b.tipsPerSkillAvg5pct > 0)
        );
      });
    }
    // Discounts filter: jobs with any discount/free perk
    if (hasDiscounts) {
      jobs = jobs.filter((j) => {
        const b = j.benefits as Record<string, unknown>;
        // Check for any key that indicates a discount or free perk
        return Object.entries(b).some(([key, val]) => {
          if (key.toLowerCase().includes('discount') && typeof val === 'number' && val > 0) return true;
          if (key.toLowerCase().includes('free') && val) return true;
          if (key === 'travelTickets' && val) return true;
          return false;
        });
      });
    }

    // No degree required filter: jobs whose requirements don't specify education or educationIds
    if (noDegreeRequired) {
      jobs = jobs.filter((j) => {
        const reqs = j.requirements as Record<string, unknown>;
        const eduIds = (reqs.educationIds ?? []) as string[];
        const edu = reqs.education as string | undefined;
        return eduIds.length === 0 && (!edu || edu === 'none');
      });
    }

    // ── Annotate with eligibility + benefits + degree info ───────────────────
    // Build a lookup of education program IDs to names/types
    const allPrograms = await prisma.educationProgram.findMany({
      select: { id: true, name: true, type: true },
    });
    const programById = new Map(allPrograms.map((p) => [p.id, p]));

    // Count total programs per type (for "any" detection)
    const totalByType = new Map<string, number>();
    for (const p of allPrograms) {
      totalByType.set(p.type, (totalByType.get(p.type) ?? 0) + 1);
    }

    const degreeTypeOrder = ['vocational', 'certificate', 'associates', 'bachelors', 'masters', 'doctorate'];
    const degreeTypeLabel: Record<string, string> = {
      vocational: 'Vocational',
      certificate: 'Certificate',
      associates: "Associate's",
      bachelors: "Bachelor's",
      masters: "Master's",
      doctorate: 'Doctorate',
    };

    const annotated = jobs.map((j) => {
      const eligResult = checkJobEligibility(j, eligPlayer);
      const benefits = getJobBenefits(j.benefits, j);
      const alreadyEmployed = player.employments.some(
        (e) => e.jobId === j.id && e.isActive,
      );
      const bikeRestriction = checkBikeRestriction(
        j.location,
        player.location,
        player.vehicleOwnerships.map((v) => ({
          endAge: v.endAge,
          vehicle: { type: v.vehicle.type, restrictedToArea: v.vehicle.restrictedToArea },
        })),
      );
      const bikeBlocked = bikeRestriction !== null;

      // Resolve required degrees
      const reqs = j.requirements as Record<string, unknown>;
      const eduIds = (reqs.educationIds ?? []) as string[];
      const resolvedDegrees = eduIds
        .map((id) => programById.get(id))
        .filter(Boolean)
        .map((p) => ({ name: p!.name, type: p!.type }));

      // Salary tiers from raiseSchedule.byDegree (must be before degree display logic)
      const schedule = j.raiseSchedule as Record<string, unknown>;
      const byDegree = (schedule.byDegree ?? null) as Record<string, number> | null;

      // Build smart degree display — array of labels for separate chips
      // If salary tiers include 'none' or 'cc', the job doesn't require a degree
      const hasByDegreeNone = byDegree && ('none' in byDegree || 'cc' in byDegree);
      const hasEducationNone = (reqs.education as string | undefined) === 'none';
      const actuallyRequiresDegree = eduIds.length > 0 && !hasByDegreeNone && !hasEducationNone;

      let degreeDisplayList: string[] = [];
      if (actuallyRequiresDegree) {
        // Group by type
        const byType = new Map<string, string[]>();
        for (const d of resolvedDegrees) {
          if (!byType.has(d.type)) byType.set(d.type, []);
          byType.get(d.type)!.push(d.name);
        }

        // Find the lowest degree type (entry-level for this job)
        const sortedTypes = [...byType.keys()].sort(
          (a, b) => degreeTypeOrder.indexOf(a) - degreeTypeOrder.indexOf(b),
        );
        const lowestType = sortedTypes[0];
        const namesForLowest = byType.get(lowestType) ?? [];

        if (lowestType === 'vocational' || lowestType === 'certificate') {
          degreeDisplayList = namesForLowest;
        } else {
          const totalOfType = totalByType.get(lowestType) ?? 0;
          if (namesForLowest.length >= totalOfType && totalOfType > 0) {
            degreeDisplayList = [`Any ${degreeTypeLabel[lowestType] ?? lowestType}`];
          } else {
            const label = degreeTypeLabel[lowestType] ?? lowestType;
            degreeDisplayList = namesForLowest.map((n) => `${label} in ${n}`);
          }
        }
      }
      const degreeDisplay = degreeDisplayList.length > 0 ? degreeDisplayList.join(', ') : 'None';

      return {
        ...j,
        eligible: eligResult.eligible && !bikeBlocked,
        eligibilityReasons: bikeBlocked
          ? [...eligResult.reasons, bikeRestriction]
          : eligResult.reasons,
        benefits,
        alreadyEmployed,
        bikeBlocked,
        resolvedDegrees,
        degreeDisplay,
        degreeDisplayList,
        salaryTiers: byDegree,
      };
    });

    const filtered = eligibleOnly ? annotated.filter((j) => j.eligible) : annotated;

    // ── Sort ──────────────────────────────────────────────────────────────────

    if (sort) {
      filtered.sort((a, b) => {
        switch (sort) {
          case 'salary_desc':  return b.baseSalary - a.baseSalary;
          case 'stress_asc':   return a.stressLevel - b.stressLevel;
          case 'time_blocks_asc': return a.timeBlocks - b.timeBlocks;
          case 'pto_desc':     return b.ptoTimeBlocks - a.ptoTimeBlocks;
          default:             return 0;
        }
      });
    }

    res.json({ jobs: filtered });
  } catch (err) {
    console.error('[jobs/list]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/jobs/search ─────────────────────────────────────────────────────

router.get('/search', authorize, async (req: Request, res: Response): Promise<void> => {
  const q = (req.query.q as string | undefined)?.trim();
  const gameSessionId = req.query.gameSessionId as string | undefined;

  if (!q) {
    res.status(400).json({ error: 'q query parameter is required' });
    return;
  }

  try {
    const dbJobs = await prisma.job.findMany({
      where: { title: { contains: q, mode: 'insensitive' } },
    });

    const jobs = dbJobs as unknown as JobRow[];

    if (gameSessionId && req.user) {
      const player = await fetchFullPlayer(req.user.userId, gameSessionId);
      if (player) {
        const eligPlayer = buildEligibilityPlayer(player);
        const annotated = jobs.map((j) => {
          const eligResult = checkJobEligibility(j, eligPlayer);
          const bikeRestriction = checkBikeRestriction(
            j.location,
            player.location,
            player.vehicleOwnerships.map((v) => ({
              endAge: v.endAge,
              vehicle: { type: v.vehicle.type, restrictedToArea: v.vehicle.restrictedToArea },
            })),
          );
          const bikeBlocked = bikeRestriction !== null;
          return {
            ...j,
            eligible: eligResult.eligible && !bikeBlocked,
            eligibilityReasons: bikeBlocked
              ? [...eligResult.reasons, bikeRestriction]
              : eligResult.reasons,
            benefits: getJobBenefits(j.benefits, j),
            alreadyEmployed: player.employments.some((e) => e.jobId === j.id && e.isActive),
            bikeBlocked,
          };
        });
        res.json({ jobs: annotated });
        return;
      }
    }

    res.json({ jobs });
  } catch (err) {
    console.error('[jobs/search]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── POST /api/jobs/:id/apply ─────────────────────────────────────────────────

router.post(
  '/:id/apply',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const { id: jobId } = req.params;

    const result = applyJobSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId, partTime, summerOnly, fromActions } = result.data;

    try {
      const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
      if (!player) {
        res.status(404).json({ error: 'Player not found in this session' });
        return;
      }

      if (player.gameSessionId !== gameSessionId) {
        res.status(403).json({ error: 'Player does not belong to this session' });
        return;
      }

      const job = await prisma.job.findUnique({ where: { id: jobId } }) as unknown as JobRow | null;
      if (!job) {
        res.status(404).json({ error: 'Job not found' });
        return;
      }

      // Already employed in this job?
      const existingEmployment = player.employments.find(
        (e) => e.jobId === jobId && e.isActive,
      );
      if (existingEmployment) {
        // Allow FT→PT switch at the same job — reset PTO
        if (!fromActions && partTime && !existingEmployment.isPartTime && job.partTime) {
          await prisma.employment.update({
            where: { id: existingEmployment.id },
            data: {
              isPartTime: true,
              ptoRemaining: resetPTOOnJobChange(),
              ...({ ptoUsed: 0 } as Record<string, unknown>),
            } as Parameters<typeof prisma.employment.update>[0]['data'],
          });

          await sendNotification(
            player.id,
            {
              type: 'info',
              category: 'job',
              title: 'Switched to Part-Time',
              message: `You switched to part-time at ${job.title}. Your accumulated PTO has been reset.`,
            },
            getIO(),
          );

          res.status(200).json({
            employment: { ...existingEmployment, isPartTime: true, ptoRemaining: 0 },
            projectedIncome: player.projectedIncome,
            deactivatedCount: 0,
            ptoReset: true,
          });
          return;
        }
        res.status(400).json({ error: 'You are already employed in this job' });
        return;
      }

      // Part-time requested but job doesn't support it
      if (partTime && !job.partTime) {
        res.status(400).json({ error: 'This job does not offer part-time employment' });
        return;
      }

      // Eligibility check
      const eligPlayer = buildEligibilityPlayer(player);
      const eligResult = checkJobEligibility(job, eligPlayer);
      if (!eligResult.eligible) {
        res.status(400).json({ error: 'Requirements not met', reasons: eligResult.reasons });
        return;
      }

      // Req 47.6 — bike restriction: block if player has bike-only transport and job is cross-area
      const bikeRestriction = checkBikeRestriction(
        job.location,
        player.location,
        player.vehicleOwnerships.map((v) => ({
          endAge: v.endAge,
          vehicle: { type: v.vehicle.type, restrictedToArea: v.vehicle.restrictedToArea },
        })),
      );
      if (bikeRestriction) {
        res.status(400).json({ error: bikeRestriction });
        return;
      }

      // Calculate new projected income (mid-year switch: half previous + half new)
      const seasonal = summerOnly ?? job.seasonal;
      if (seasonal && !job.seasonal) {
        res.status(400).json({ error: 'This job is not offered as summer-only work.' });
        return;
      }
      const prevSalary = currentTotalSalary(player);
      const salary = startingSalary(job, player.educations.filter((edu) => edu.graduated).map((edu) => edu.program.type));
      const newProjectedIncome = seasonal
        ? player.projectedIncome + annualEmploymentPay(salary, partTime, true)
        : calculateProjectedIncomeAfterJobChange(
        prevSalary,
        salary,
        partTime,
      );

      // Deactivate previous full-time job if this is a full-time position
      // (players can hold multiple jobs if canBeSecondJob is set, but only one primary)
      const benefits = getJobBenefits(job.benefits, job);
      const isSecondJob = benefits.canBeSecondJob;

      const employmentsToDeactivate: string[] = [];
      if (!isSecondJob && !partTime && !seasonal) {
        // Deactivate any existing primary (non-second) full-time jobs
        for (const emp of player.employments) {
          if (!emp.isActive || emp.isSeasonal) continue;
          const empBenefits = getJobBenefits(emp.job.benefits, emp.job as unknown as JobRow);
          if (!empBenefits.canBeSecondJob) {
            employmentsToDeactivate.push(emp.id);
          }
        }
      }

      const currentJobUnits = player.employments
        .filter((emp) => emp.isActive && !employmentsToDeactivate.includes(emp.id))
        .reduce((total, emp) => total + (emp.isSeasonal || emp.isPartTime ? 1 : 2), 0);
      const newJobUnits = seasonal || partTime ? 1 : 2;
      if (currentJobUnits + newJobUnits > 6) {
        res.status(400).json({ error: 'You can only work the equivalent of three full-time jobs.' });
        return;
      }

      if (Math.random() >= jobOfferChance(job.easeOfGetting)) {
        await prisma.$transaction(async (tx) => {
          await recordStandaloneActionTime(tx, { playerId: player.id, actionName: 'Find a Job', blocks: 2, expectedUpdate: player.updatedAt });
          await tx.player.update({ where: { id: player.id }, data: { stress: Math.min(100, player.stress + 15) } });
        });
        res.status(200).json({ hired: false, message: 'The employer went with another candidate. You spent 2 time blocks.' });
        return;
      }

      // Resolve location for this employment
      const chosenLocation =
        job.location === 'both' ? player.location : job.location;

      // Persist in transaction
      const newEmployment = await prisma.$transaction(async (tx) => {
        await recordStandaloneActionTime(tx, { playerId: player.id, actionName: 'Find a Job', blocks: 2, expectedUpdate: player.updatedAt });
        // Deactivate replaced jobs — reset PTO on job change
        for (const empId of employmentsToDeactivate) {
          await tx.employment.update({
            where: { id: empId },
            data: {
              isActive: false,
              endAge: player.age,
              endReason: 'quit',
              ptoRemaining: resetPTOOnJobChange(),
              ...({ ptoUsed: 0 } as Record<string, unknown>),
            } as Parameters<typeof tx.employment.update>[0]['data'],
          });
        }

        // Create new employment record
        const created = await tx.employment.create({
          data: {
            playerId: player.id,
            jobId,
            startAge: player.age,
            currentSalary: salary,
            yearsOfService: 0,
            ptoRemaining: partTime || seasonal ? 0 : job.ptoTimeBlocks,
            unpaidTimeOffRemaining: seasonal ? 0 : 2,
            isActive: true,
            isPartTime: partTime,
            isSeasonal: seasonal,
            consecutiveMissedRaiseYears: 0,
            // chosenLocation added after last Prisma client generation — cast needed
            ...({ chosenLocation } as Record<string, unknown>),
          } as Parameters<typeof tx.employment.create>[0]['data'],
        });

        // Update projected income
        await tx.player.update({
          where: { id: player.id },
          data: { projectedIncome: newProjectedIncome, stress: Math.min(100, player.stress + 15) },
        });

        return created;
      });

      // Grant professional license if this job awards one (Req 43.7)
      const session = await prisma.gameSession.findUnique({
        where: { id: gameSessionId },
        select: { currentYear: true },
      });
      const updatedCerts = autoGrantFromJob(player, job.title, session?.currentYear ?? 0);
      if (updatedCerts !== null) {
        await prisma.player.update({
          where: { id: player.id },
          data: { certifications: updatedCerts as unknown as Prisma.InputJsonValue },
        });
      }

      // Notify player
      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'job',
          title: 'New Job',
          message: `You are now employed as a ${job.title}!`,
        },
        getIO(),
      );

      // Broadcast state change
      getIO().to(`game:${gameSessionId}`).emit('playerStateChanged', {
        playerId: player.id,
        changes: { projectedIncome: newProjectedIncome },
      });

      res.status(201).json({
        employment: newEmployment,
        projectedIncome: newProjectedIncome,
        deactivatedCount: employmentsToDeactivate.length,
      });
    } catch (err) {
      if (err instanceof ActionTimeConflict) {
        res.status(409).json({ error: err.message });
        return;
      }
      console.error('[jobs/apply]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// ─── POST /api/jobs/:id/quit ──────────────────────────────────────────────────

router.post(
  '/:id/quit',
  authorize,
  validatePlayerAlive,
  async (req: Request, res: Response): Promise<void> => {
    const { id: jobId } = req.params;

    const result = quitJobSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId } = result.data;

    try {
      const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
      if (!player) {
        res.status(404).json({ error: 'Player not found in this session' });
        return;
      }

      const employment = player.employments.find(
        (e) => e.jobId === jobId && e.isActive,
      );
      if (!employment) {
        res.status(404).json({ error: 'Active employment not found for this job' });
        return;
      }

      // Deactivate employment and recalculate projected income
      const salaryLost = annualEmploymentPay(employment.currentSalary, employment.isPartTime, employment.isSeasonal);
      const newProjectedIncome = Math.max(0, player.projectedIncome - salaryLost * 0.5);

      await prisma.$transaction(async (tx) => {
        await tx.employment.update({
          where: { id: employment.id },
          data: {
            isActive: false,
            endAge: player.age,
            endReason: 'quit',
            ptoRemaining: resetPTOOnJobChange(),
            ...({ ptoUsed: 0 } as Record<string, unknown>),
          } as Parameters<typeof tx.employment.update>[0]['data'],
        });
        await tx.player.update({
          where: { id: player.id },
          data: { projectedIncome: newProjectedIncome },
        });
      });

      getIO().to(`game:${gameSessionId}`).emit('playerStateChanged', {
        playerId: player.id,
        changes: { projectedIncome: newProjectedIncome },
      });

      res.json({ success: true, projectedIncome: newProjectedIncome });
    } catch (err) {
      console.error('[jobs/quit]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export default router;
