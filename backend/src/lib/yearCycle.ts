import type { Server } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData,
} from '../socket/events';
import { prisma } from './prisma';
import { moneyText } from './moneyText';
import { Prisma } from '@prisma/client';
import { YEAR_OPENING_PENDING } from './yearOpening';
import { finishPendingYearOpening } from './openingCards';
import {
  generateInflationRates,
  applyInflation,
  applyGlobalCatalogInflation,
  type InflationRates,
} from './inflation';
import { shiftTaxBrackets } from './financials';
import {
  calculateAnnualSkillGains,
  checkGraduationRequirements,
  type EduProgramRow,
} from './education';
import {
  calculateMarriageCompatibility,
  applyMarriageTraitGains,
  marriageCompatibilityLowFactors,
  type MarriageCompatibilityRecord,
} from './relationships';
import { evaluateCompatibilityWarning } from './compatibilityWarnings';
import { calculatePetLemons } from './pets';
import { settleYearEndPitcher, recalculatePitcherGoal } from './pitcher';
import { calculatePTOAccrual } from './pto';
import { calculateInternshipJobPayReduction } from './internship';
import {
  checkCertificationExpiry,
  revokeCertification,
  grantCertification,
  hasCertification,
  type CertificationEntry,
} from './certifications';
import {
  restoreTemporaryHealth,
  type MutableHealthState,
} from './healthStress';
import type { ParentContributions } from './playerInit';
import { getMandatoryExpensesTotal } from './expenses';
import { academicBlockTarget } from './academicActions';
import { rewardCompletedAdoption } from './goodDeeds';
import { generateChildAge } from './relationships';
import { checkJobHealthRequirement } from './jobs';
import { annualEmploymentPay } from './actionTime';
import { finalizeScheduledDivorce } from './divorce';
import { finalizePendingMarriage } from './pendingMarriage';
import { COUCH_STRESS } from './housingRules';
import { annualSolarLemons } from './housing';
import { FAMILY_MEMBER_COST_FORMULAS } from './actionGuidanceRules';
import { rollBirths } from './expectedBirths';

type IO = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

// ─── Types ────────────────────────────────────────────────────────────────────

interface TaxBracket {
  minIncome: number;
  maxIncome: number | null;
  rate: number;
  filingStatus: 'single' | 'married';
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Flat health loss (percentage-points, not %) per year based on age decade.
 * E.g., age 70+ loses exactly 4 health points per year, not 4% of maxHealth.
 * (Req 16.1–16.5)
 */
function agingHealthLoss(age: number): number {
  if (age >= 80) return 5;
  if (age >= 70) return 4;
  if (age >= 60) return 3;
  if (age >= 50) return 2;
  if (age >= 40) return 1;
  return 0;
}

// ─── sendNotification ─────────────────────────────────────────────────────────

export async function sendNotification(
  playerId: string,
  notification: {
    type: 'info' | 'warning' | 'success' | 'error';
    category: string;
    title: string;
    message: string;
    persistent?: boolean;
    dismissible?: boolean;
    actionRequired?: boolean;
    actionUrl?: string;
  },
  io?: IO,
): Promise<void> {
  const saved = await prisma.notification.create({
    data: {
      playerId,
      type: notification.type,
      category: notification.category,
      title: notification.title,
      message: notification.message,
      persistent: notification.persistent ?? false,
      dismissible: notification.dismissible ?? true,
      actionRequired: notification.actionRequired ?? false,
      actionUrl: notification.actionUrl ?? null,
    },
  });

  if (io) {
    io.to(`player:${playerId}`).emit('notification', {
      id: saved.id,
      playerId: saved.playerId,
      type: saved.type as 'info' | 'warning' | 'success' | 'error',
      category: saved.category,
      title: saved.title,
      message: saved.message,
      persistent: saved.persistent,
      actionRequired: saved.actionRequired,
    });
  }
}

// ─── sendSystemMessage ────────────────────────────────────────────────────────

/**
 * Send a system chat message to all players in a game session.
 * System messages are styled differently in the UI (gray italic).
 */
export async function sendSystemMessage(
  sessionId: string,
  content: string,
  io?: IO,
): Promise<void> {
  const saved = await prisma.message.create({
    data: {
      gameSessionId: sessionId,
      playerId: null,
      playerName: 'System',
      content,
      isSystemMessage: true,
      reactions: [],
    },
  });

  if (io) {
    io.to(`game:${sessionId}`).emit('messageReceived', {
      id: saved.id,
      gameSessionId: saved.gameSessionId,
      playerId: '',
      playerName: 'System',
      content: saved.content,
      timestamp: saved.createdAt.toISOString(),
      reactions: [],
      isSystemMessage: true,
    });
  }
}

// ─── handlePlayerDeath ────────────────────────────────────────────────────────

/**
 * Handle a player's death:
 *  1. Mark player as deceased (isAlive = false)
 *  2. Emit `playerDied` to the player's socket and the session room
 *  3. Send a system chat message
 *  4. Recalculate pitcher goal (living players only)
 *  5. Check if ALL players are now dead → end game
 *
 * Requirements: Req 16.7–16.9
 */
export async function handlePlayerDeath(
  playerId: string,
  sessionId: string,
  io: IO,
): Promise<void> {
  // 1. Mark deceased
  const deceased = await prisma.player.update({
    where: { id: playerId },
    data: { isAlive: false },
    select: { id: true, name: true, age: true, gameSessionId: true },
  });

  // 2. Emit playerDied to the session room
  io.to(`game:${sessionId}`).emit('playerDied', {
    playerId: deceased.id,
    playerName: deceased.name,
    age: deceased.age,
  });

  // Also emit playerStateChanged so clients update their UI
  io.to(`game:${sessionId}`).emit('playerStateChanged', {
    playerId: deceased.id,
    changes: { isAlive: false },
  });

  // 3. System chat message
  await sendSystemMessage(
    sessionId,
    `💀 ${deceased.name} has passed away at age ${deceased.age}. Their contributions to the community will be remembered.`,
    io,
  );

  // 4. Recalculate pitcher goal (living players only)
  await recalculatePitcherGoal(sessionId);

  // 5. Check if all players are now dead → end game
  const livingCount = await prisma.player.count({
    where: { gameSessionId: sessionId, isAlive: true },
  });

  if (livingCount === 0) {
    await prisma.gameSession.update({
      where: { id: sessionId },
      data: { status: 'ended', endReason: 'all_deceased' },
    });

    io.to(`game:${sessionId}`).emit('gameEnded', {
      reason: 'all_deceased',
      finalStats: { message: 'All players have passed away.' },
    });
  }
}

// ─── calculatePensionPayment ──────────────────────────────────────────────────

/**
 * Calculate annual pension payment for a retired player.
 * Formula: pensionPercentage * baseSalary * yearsOfService
 * (pensionPercentage is stored as a decimal, e.g. 0.02 = 2%)
 *
 * Requirements: Req 38
 */
export function calculatePensionPayment(
  pensionPercentage: number,
  baseSalary: number,
  yearsOfService: number,
): number {
  return pensionPercentage * baseSalary * yearsOfService;
}

// ─── checkAdoptionAvailability ────────────────────────────────────────────────

export async function checkAdoptionAvailability(sessionId: string, io?: IO): Promise<void> {
  const session = await prisma.gameSession.findUnique({ where: { id: sessionId } });
  if (!session) return;

  const pendingApplications = await prisma.adoptionApplication.findMany({
    where: {
      status: 'pending',
      availableYear: { lte: session.currentYear },
      player: { gameSessionId: sessionId, isAlive: true },
    },
    include: { player: true },
  });

  for (const app of pendingApplications) {
    await prisma.adoptionApplication.update({
      where: { id: app.id },
      data: { status: 'available' },
    });

    await sendNotification(
      app.playerId,
      {
        type: 'success',
        category: 'family',
        title: 'Adoption Available',
        message: 'A child is available for adoption!',
        persistent: true,
        actionRequired: true,
      },
      io,
    );
  }
}

// ─── lemonsForAge (pitcher goal helper) ──────────────────────────────────────

function lemonsForAge(age: number): number {
  if (age < 20) return 0;
  if (age <= 22) return 10;
  if (age <= 30) return 20;
  if (age <= 50) return 40;
  if (age <= 65) return 60;
  return 80;
}

// ─── startNewYear ─────────────────────────────────────────────────────────────

const yearTransitions = new Map<string, Promise<void>>();

export async function startNewYear(sessionId: string, io: IO): Promise<void> {
  const pending = yearTransitions.get(sessionId);
  if (pending) return pending;
  const transition = advanceYear(sessionId, io);
  yearTransitions.set(sessionId, transition);
  try {
    await transition;
  } finally {
    yearTransitions.delete(sessionId);
  }
}

async function advanceYear(sessionId: string, io: IO): Promise<void> {
  const openingStartedAt = new Date();
  // 1. Fetch session
  const session = await prisma.gameSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new Error(`Session ${sessionId} not found`);

  // 2. Fetch all living players with relations
  const players = await prisma.player.findMany({
    where: { gameSessionId: sessionId, isAlive: true },
    include: {
      employments: { where: { isActive: true }, include: { job: true } },
      educations: { where: { isActive: true }, include: { program: true } },
      children: true,
      pets: true,
      adoptionApplications: { where: { status: 'pending' } },
      housingOwnerships: { where: { endAge: null }, include: { housing: true } },
    },
  });
  if (!players.length || players.some((player) => !player.yearComplete)) return;

  // 3. Generate inflation rates once for this year (same rates apply to all players)
  const currentInflationRates = (session.inflationRates as unknown) as InflationRates[];
  const newRates = generateInflationRates(session.currentYear + 1);
  const updatedInflationRates = [...currentInflationRates, newRates];

  // 4. Process each player
  for (const player of players) {
    const newlywed = player.pendingMarriage ? await finalizePendingMarriage(player.id) : null;
    if (newlywed) {
      Object.assign(player, newlywed);
      await sendNotification(player.id, { type: 'success', category: 'family', title: 'Congratulations on Your Marriage!',
        message: 'Your wedding took place. You and your spouse now share your household finances.' }, io);
    }
    const divorce = await finalizeScheduledDivorce(player, session.currentYear + 1);
    if (divorce) {
      Object.assign(player, divorce.state);
      const { impact, settlement } = divorce;
      await sendNotification(player.id, {
        type: 'warning', category: 'family', title: 'Divorce finalized', persistent: true,
        actionRequired: divorce.vehicleReview || impact.afterCareBlocks > 0,
        message: `Your spouse is no longer part of your household. After the settlement: $${moneyText(settlement.playerMoney)} cash, $${moneyText(settlement.playerRetirementSavings)} retirement savings, and $${moneyText(settlement.playerLoanBalance)} debt. ` +
          `With your current plan, childcare costs $${impact.annualChildcareAtCurrentPlan.toLocaleString()} and uses ${impact.afterCareBlocks} blocks (previously ${impact.beforeCareBlocks} for the same child ages). ` +
          (impact.annualChildcareToKeepCareTime === null ? '' : `The cheapest plan that restores that care time costs $${impact.annualChildcareToKeepCareTime.toLocaleString()} per year. `) +
          `Review your childcare and housing${divorce.vehicleReview ? ', and arrange transportation that fits your family' : ''}.`,
      }, io);
    }
    const traits = player.traits as Record<string, number>;
    const skills = player.skills as Record<string, number>;

    // a. Increment age
    const newAge = player.age + 1;
    const dueBabies = player.birthDueYear !== null && player.birthDueYear <= session.currentYear + 1
      ? player.expectedBabies : 0;
    const newborns = dueBabies ? rollBirths(dueBabies, player.age) : 0;

    // b. Restore temporary health debt at year start
    const healthState: MutableHealthState = {
      health: player.health,
      maxHealth: player.maxHealth,
      temporaryHealthDebt: player.temporaryHealthDebt ?? 0,
    };
    restoreTemporaryHealth(healthState);

    // c. Aging health loss (semi-permanent — reduces current health only, maxHealth unchanged)
    //    Flat percentage-point loss per age decade (not percentage of maxHealth)
    const healthLoss = agingHealthLoss(newAge);
    const newHealth = Math.max(0, healthState.health - healthLoss);
    const newMaxHealth = healthState.maxHealth;

    // c. Reset stress and apply the new year's housing stress.
    const activeHousingRecord = player.housingOwnerships.find((h) => h.endAge === null);
    const onCouch = activeHousingRecord?.housing?.type === 'couch';
    const newStress = Math.min(100, (divorce?.settlement.stressAdded ?? 0) + (onCouch ? COUCH_STRESS : 0));

    // d. Retirement check — mark player retired at 65 (Req 15.5)
    const isNowRetired = player.isRetired || newAge >= 65;

    // e. Auto-retire spouse at 65 (Req 15.8) and terminate employment
    const spouse = player.spouse as Record<string, unknown> | null;
    let updatedSpouse = spouse;
    if (spouse && typeof spouse.age === 'number' && !spouse.isRetired) {
      const spouseNewAge = (spouse.age as number) + 1;
      if (spouseNewAge >= 65) {
        updatedSpouse = { ...spouse, age: spouseNewAge, isRetired: true, jobId: null, salary: 0 };
        // Notify player that spouse has retired
        await sendNotification(
          player.id,
          {
            type: 'info',
            category: 'family',
            title: 'Spouse Retired',
            message: `Your spouse has turned ${spouseNewAge} and is now retired.`,
            persistent: true,
          },
          io,
        );
      } else {
        updatedSpouse = { ...spouse, age: spouseNewAge };
        // Notify player when spouse is approaching retirement (age 64)
        if (spouseNewAge === 64) {
          await sendNotification(
            player.id,
            {
              type: 'info',
              category: 'family',
              title: 'Spouse Approaching Retirement',
              message: 'Your spouse will retire next year at age 65.',
              persistent: false,
            },
            io,
          );
        }
        else if (spouseNewAge === 60) {
          await sendNotification(
            player.id,
            {
              type: 'info',
              category: 'family',
              title: 'Spouse Approaching Retirement',
              message: 'Your spouse will retire at age 65.',
              persistent: false,
            },
            io,
          );
        }
      }
    } else if (spouse && typeof spouse.age === 'number') {
      updatedSpouse = { ...spouse, age: (spouse.age as number) + 1 };
    }

    // e2. Spouse CPR auto-renewal — charge $75 every 2 years if spouse has CPR cert (Req 43)
    const CPR_RENEWAL_COST = 75;
    const CPR_RENEWAL_INTERVAL = 2;
    let spouseCprCharge = 0;
    if (updatedSpouse && hasCertification({ certifications: updatedSpouse.certifications }, 'cpr', session.currentYear)) {
      const spouseCprYear = (updatedSpouse as Record<string, unknown>).spouseCprYear as number | undefined;
      if (spouseCprYear === undefined || (session.currentYear + 1 - spouseCprYear) >= CPR_RENEWAL_INTERVAL) {
        spouseCprCharge = CPR_RENEWAL_COST;
        // Renew the CPR certification by granting it again (extends expiry by 2 years)
        const renewedCerts = grantCertification(
          { certifications: updatedSpouse.certifications },
          'cpr',
          session.currentYear + 1,
        );
        updatedSpouse = {
          ...updatedSpouse,
          certifications: renewedCerts,
          spouseCprYear: session.currentYear + 1,
        };
        await sendNotification(
          player.id,
          {
            type: 'info',
            category: 'certification',
            title: 'Spouse CPR Certification Auto-Renewed',
            message: `Your spouse's CPR certification has been automatically renewed ($${CPR_RENEWAL_COST}).`,
          },
          io,
        );
      }
    }

    // e3. Check player CPR certification expiry (Req 43)
    let updatedCertifications = player.certifications as unknown as CertificationEntry[];
    const expiredCerts = checkCertificationExpiry(player, session.currentYear + 1);
    for (const expired of expiredCerts) {
      if (expired.type === 'cpr') {
        updatedCertifications = revokeCertification(
          { certifications: updatedCertifications },
          'cpr',
        );
        await sendNotification(
          player.id,
          {
            type: 'warning',
            category: 'certification',
            title: 'CPR Certification Expired',
            message:
              'Your CPR certification has expired. Renew it or you will not be eligible for certain jobs and actions that require a CPR certification.',
            persistent: true,
            actionRequired: true,
          },
          io,
        );
      }
    }

    // e3b. Check spouse CPR certification expiry
    if (updatedSpouse && Array.isArray(updatedSpouse.certifications)) {
      const spouseCerts = updatedSpouse.certifications as CertificationEntry[];
      const spouseExpiredCerts = spouseCerts.filter(
        (cert) => cert.type === 'cpr' && cert.expiresYear != null && session.currentYear + 1 > cert.expiresYear,
      );
      if (spouseExpiredCerts.length > 0) {
        updatedSpouse = {
          ...updatedSpouse,
          certifications: spouseCerts.filter((cert) => cert.type !== 'cpr'),
        };
        await sendNotification(
          player.id,
          {
            type: 'warning',
            category: 'certification',
            title: "Spouse's CPR Certification Expired",
            message:
              "Your spouse's CPR certification has expired. They are no longer eligible for certain jobs that require CPR certification.",
            persistent: true,
          },
          io,
        );
      }
    }

    // e4. Parents' move-out deadline reminder (parent-contribution roll).
    // parentMaxAge: null = parents can never house you, -1 = no limit, N = out by N.
    const parentMaxAge = (player.parentContributions as ParentContributions | null)?.maxParentAge;
    if (activeHousingRecord?.housing.type === 'parent' && typeof parentMaxAge === 'number' && parentMaxAge > 0) {
      if (newAge === parentMaxAge - 2 || newAge === parentMaxAge) {
        await sendNotification(
          player.id,
          {
            type: newAge === parentMaxAge ? 'warning' : 'info',
            category: 'housing',
            title: 'Time to Think About Moving Out',
            message:
              newAge === parentMaxAge
                ? `Your parents expect you out of the house this year (age ${parentMaxAge}). Secure your own housing before the year ends.`
                : `Your parents expect you to move out by age ${parentMaxAge}. Start planning your own housing.`,
            persistent: true,
            actionRequired: newAge === parentMaxAge,
          },
          io,
        );
      }
    }

    // e5. Couch-surfing: increment the lifetime counter and warn on the last year.
    const prevCouchYears =
      (player as unknown as { couchSurfYearsUsed?: number }).couchSurfYearsUsed ?? 0;
    const newCouchSurfYearsUsed = onCouch ? prevCouchYears + 1 : prevCouchYears;
    if (onCouch && newCouchSurfYearsUsed >= 2) {
      await sendNotification(
        player.id,
        {
          type: 'warning',
          category: 'housing',
          title: "Last Year on a Friend's Couch",
          message:
            "You've been couch-surfing for 2 years — you must move into your own housing before this year ends.",
          persistent: true,
          actionRequired: true,
        },
        io,
      );
    }

    // e6. No job + projected to end the year short → nudge them to find work.
    {
      const hasJob = player.employments.some((e) => e.isActive);
      const sp = player.spouse as { salary?: number } | null;
      const spouseIncome = player.maritalStatus === 'married' ? (sp?.salary ?? 0) : 0;
      if (!isNowRetired && !hasJob && spouseIncome === 0) {
        const mandatoryExpenses = await getMandatoryExpensesTotal(player.id);
        if (player.money + player.projectedIncome - mandatoryExpenses < 1000) {
          await sendNotification(
            player.id,
            {
              type: 'warning',
              category: 'finances',
              title: 'Money Is Running Short',
              message:
                "You have no job and your funds are projected to run low after this year's expenses. Consider doing 'Find a Job' before the year ends.",
              persistent: true,
            },
            io,
          );
        }
      }
    }

    // f. Notify player when they reach retirement age (Req 15.5)
    if (!player.isRetired && newAge === 65) {
      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'year',
          title: 'You Are Now Retired!',
          message:
            'You have reached age 65. Your retirement savings are now accessible without penalty. You may continue working if you choose.',
          persistent: true,
        },
        io,
      );
    }

    // g. Pension payments for retired players with pension-eligible jobs (Req 38)
    let pensionIncome = 0;
    if (isNowRetired) {
      for (const employment of player.employments) {
        const job = employment.job;
        if (job.hasPension && job.pensionPercentage && employment.yearsOfService > 0) {
          const payment = calculatePensionPayment(
            job.pensionPercentage,
            job.baseSalary,
            employment.yearsOfService,
          );
          pensionIncome += payment;
        }
      }
    }

    // g2. Spouse pension payments if spouse is retired (Req 38 extended)
    let spousePensionIncome = 0;
    if (updatedSpouse && typeof updatedSpouse.isRetired === 'boolean' && updatedSpouse.isRetired) {
      if (updatedSpouse.jobId && typeof updatedSpouse.jobId === 'string') {
        const spouseJob = await prisma.job.findUnique({ where: { id: updatedSpouse.jobId } });
        if (spouseJob?.hasPension && spouseJob.pensionPercentage) {
          // Estimate spouse years of service (can't track precisely without employment records)
          // Use a conservative estimate: spouse current position took 5 years on average
          const estimatedSpouseYearsOfService = 5;
          spousePensionIncome = calculatePensionPayment(
            spouseJob.pensionPercentage,
            spouseJob.baseSalary,
            estimatedSpouseYearsOfService,
          );
        }
      }
    }

    // h. Check job health requirements and apply grace period logic
    let newJobHealthGracePeriod = player.jobHealthGracePeriod ?? 0;
    const healthCheckUpdates: Array<{
      employmentId: string;
      action: 'none' | 'warn' | 'fire';
      jobTitle: string;
      jobMinHealth: number | undefined;
    }> = [];

    for (const employment of player.employments) {
      if (!employment.isActive) continue;

      const job = employment.job;
      const jobMinHealth = (job.requirements as Record<string, unknown>)?.minHealth as number | undefined;

      const healthCheck = checkJobHealthRequirement(newHealth, jobMinHealth, newJobHealthGracePeriod);

      // Update grace period based on this employment's check
      newJobHealthGracePeriod = healthCheck.gracePeriodYear;

      if (healthCheck.recommendedAction === 'warn') {
        await sendNotification(
          player.id,
          {
            type: 'warning',
            category: 'job',
            title: 'Health Below Job Requirement',
            message: `Your health (${newHealth.toFixed(0)}%) has fallen below the minimum required for your job as ${job.title} (${jobMinHealth}%). You have one year to recover or you will be fired.`,
            persistent: true,
            actionRequired: false,
          },
          io,
        );
      }

      if (healthCheck.recommendedAction === 'fire') {
        healthCheckUpdates.push({
          employmentId: employment.id,
          action: 'fire',
          jobTitle: job.title,
          jobMinHealth,
        });
      }
    }

    // h. Process job raises for each active employment
    const employmentUpdates: Array<{
      id: string;
      currentSalary: number;
      yearsOfService: number;
      consecutiveMissedRaiseYears: number;
      isActive: boolean;
      endReason: string | null;
      endAge: number | null;
      ptoRemaining: number;
      ptoUsed: number;
      unpaidTimeOffRemaining: number;
      healthGracePeriodYear: number;
    }> = [];

    for (const employment of player.employments) {
      const job = employment.job;
      const raiseSchedule = Array.isArray(job.raiseSchedule)
        ? job.raiseSchedule as Array<{ years: number; percentage: number }> : [];
      const org = traits.organization ?? 0;
      const comm = traits.communication ?? 0;

      let currentSalary = employment.currentSalary;
      let consecutiveMissedRaiseYears = employment.consecutiveMissedRaiseYears;
      let isActive = employment.isActive;
      let endReason: string | null = employment.endReason;
      let endAge: number | null = employment.endAge;

      // Check if this year's service matches a raise milestone
      const milestone = raiseSchedule.find((r) => r.years === employment.yearsOfService);

      if (milestone) {
        const meetsRaiseReqs = org >= 25 && comm >= 25;
        if (meetsRaiseReqs) {
          // Apply raise
          currentSalary = currentSalary * (1 + milestone.percentage / 100);
          consecutiveMissedRaiseYears = 0;
        } else {
          // Withhold raise
          consecutiveMissedRaiseYears += 1;
          if (consecutiveMissedRaiseYears >= 2) {
            // Fire the player
            isActive = false;
            endReason = 'fired_performance';
            endAge = newAge;
          }
        }
      } else {
        // Not a milestone year — still check org/comm for consecutive tracking
        const meetsReqs = org >= 25 && comm >= 25;
        if (!meetsReqs) {
          consecutiveMissedRaiseYears += 1;
          if (consecutiveMissedRaiseYears >= 2) {
            isActive = false;
            endReason = 'fired_performance';
            endAge = newAge;
          }
        } else {
          consecutiveMissedRaiseYears = 0;
        }
      }

      // PTO accrual: add base PTO + milestone bonus (every 10 years of service)
      // Only full-time jobs with ptoTimeBlocks > 0 accrue PTO
      const newYearsOfService = employment.yearsOfService + 1;
      let newPtoRemaining = employment.ptoRemaining;
      if (!employment.isPartTime && !employment.isSeasonal && job.ptoTimeBlocks > 0) {
        const accrual = calculatePTOAccrual(newYearsOfService, job.ptoTimeBlocks);
        newPtoRemaining += accrual;
      }

      // Reset ptoUsed for the new year (PTO itself carries over, but "used this year" resets)
      const newPtoUsed = 0;

      // Reset unpaid time off to job's base value for the new year
      const newUnpaidTimeOff = employment.isSeasonal ? 0 : 2;

      // Apply health-based auto-fire if needed
      const healthFireCheck = healthCheckUpdates.find((h) => h.employmentId === employment.id);
      if (healthFireCheck?.action === 'fire') {
        isActive = false;
        endReason = 'fired_health';
        endAge = newAge;

        await sendNotification(
          player.id,
          {
            type: 'error',
            category: 'job',
            title: 'Fired Due to Health',
            message: `You have been fired from your job as ${healthFireCheck.jobTitle} because your health (${newHealth.toFixed(0)}%) remained below the required minimum (${healthFireCheck.jobMinHealth}%) for more than one year.`,
            persistent: true,
            actionRequired: false,
          },
          io,
        );
      }

      if (endReason === 'fired_performance' && employment.isActive) {
        await sendNotification(player.id, { type: 'error', category: 'job', title: 'Job lost',
          message: `You lost your job as ${job.title} after missing the performance requirements.` }, io);
      } else if (isActive && currentSalary > employment.currentSalary) {
        await sendNotification(player.id, { type: 'success', category: 'job', title: 'You got a raise!',
          message: `Your base salary as ${job.title} increased to $${Math.round(currentSalary).toLocaleString()}.` }, io);
      }

      employmentUpdates.push({
        id: employment.id,
        currentSalary,
        yearsOfService: newYearsOfService,
        consecutiveMissedRaiseYears,
        isActive,
        endReason,
        endAge,
        ptoRemaining: newPtoRemaining,
        ptoUsed: newPtoUsed,
        unpaidTimeOffRemaining: newUnpaidTimeOff,
        healthGracePeriodYear: newJobHealthGracePeriod,
      });
    }

    // Apply internship job pay reduction if player did internship this year
    // Reduce salary payment by 25% for this year (applied as a deduction at year-end)
    const didInternship = (player as unknown as { didInternshipThisYear: boolean })
      .didInternshipThisYear ?? false;
    let internshipPayDeduction = 0;
    if (didInternship && player.employments.length > 0) {
      for (const employment of player.employments) {
        const normalSalary = annualEmploymentPay(employment.currentSalary, employment.isPartTime, employment.isSeasonal);
        const reducedSalary = calculateInternshipJobPayReduction(normalSalary);
        internshipPayDeduction += normalSalary - reducedSalary;
      }
    }

    // e. Apply job annual skill/trait gains
    const newSkills = { ...skills };
    const newTraits = { ...traits };

    for (const employment of player.employments) {
      const annualGains = (employment.job.annualGains ?? {}) as {
        skills?: Record<string, number>;
        traits?: Record<string, number>;
        [key: string]: unknown;
      };
      const gainMultiplier = annualEmploymentPay(1, employment.isPartTime, employment.isSeasonal);
      for (const [key, gain] of Object.entries(annualGains)) {
        if (typeof gain !== 'number') continue;
        const attributes = key in newSkills ? newSkills : newTraits;
        if (key in attributes) attributes[key] = Math.min(100, attributes[key] + gain * gainMultiplier);
      }
      if (annualGains.skills) {
        for (const [skill, gain] of Object.entries(annualGains.skills)) {
          newSkills[skill] = Math.min(100, (newSkills[skill] ?? 0) + gain * gainMultiplier);
        }
      }
      if (annualGains.traits) {
        for (const [trait, gain] of Object.entries(annualGains.traits)) {
          newTraits[trait] = Math.min(100, (newTraits[trait] ?? 0) + gain * gainMultiplier);
        }
      }
    }

    // f. Process annual education progress — grant skills, advance credits, check graduation
    const educationUpdates: Array<{
      id: string;
      creditsCompleted: { generalEducation: number; field: number; major: number };
      graduated: boolean;
      graduationAge: number | null;
      isActive: boolean;
      clearScholarships: boolean;
    }> = [];

    const academicHistory = player.educations.length ? await prisma.actionHistory.findMany({
      where: { playerId: player.id, year: session.currentYear },
      select: { totalTimeBlocks: true, action: { select: { category: true } } },
    }) : [];
    const academicBlocks = academicHistory.reduce((sum, row) => sum +
      (Array.isArray(row.action.category) && row.action.category.includes('schoolwork') ? row.totalTimeBlocks : 0), 0);
    for (const edu of player.educations) {
      const program = edu.program as unknown as EduProgramRow;
      const credits = edu.creditsCompleted as { generalEducation: number; field: number; major: number };

      // Grant annual skill/trait gains
      const target = academicBlockTarget(program.type, edu.isPartTime, newTraits.perseverance ?? 0, newTraits.organization ?? 0);
      const progress = Math.min(1, academicBlocks / target);
      const gains = calculateAnnualSkillGains(program, edu.isPartTime);
      for (const [skill, gain] of Object.entries(gains)) {
        if (skill in newSkills) {
          newSkills[skill] = Math.min(100, (newSkills[skill] ?? 0) + gain * progress);
        } else {
          newTraits[skill] = Math.min(100, (newTraits[skill] ?? 0) + gain * progress);
        }
      }

      const newCredits = { ...credits };
      let credit = progress * (edu.isPartTime ? 0.5 : 1);
      for (const key of ['generalEducation', 'field', 'major'] as const) {
        const earned = Math.min(credit, Math.max(0, program.totalCredits[key] - newCredits[key]));
        newCredits[key] += earned;
        credit -= earned;
      }

      // Check graduation
      const gradCheck = checkGraduationRequirements(program, newCredits, newSkills, newTraits);
      let graduated = edu.graduated;
      let graduationAge: number | null = edu.graduationAge;
      let isActive = edu.isActive;

      let clearScholarships = false;
      if (!graduated && gradCheck.canGraduate) {
        graduated = true;
        graduationAge = newAge;
        isActive = false;
        clearScholarships = true; // surplus scholarship money goes away on graduation

        // Grant certifications from graduation using structured cert system
        if (program.grantsOnGraduation && program.grantsOnGraduation.length > 0) {
          const { autoGrantFromEducation } = await import('./certifications');
          updatedCertifications = autoGrantFromEducation(
            { certifications: updatedCertifications },
            program.name,
            program.grantsOnGraduation,
            session.currentYear + 1,
          );
        }

        await sendNotification(
          player.id,
          {
            type: 'success',
            category: 'education',
            title: 'Congratulations, Graduate!',
            message: `You graduated from ${program.name}! Time to update your job search.`,
          },
          io,
        );
      }

      educationUpdates.push({
        id: edu.id,
        creditsCompleted: newCredits,
        graduated,
        graduationAge,
        isActive,
        clearScholarships,
      });
    }

    // g. Age children — increment age; notify if turns 18
    const childUpdates: Array<{ id: string; age: number }> = [];
    for (const child of player.children) {
      const newChildAge = child.age + 1;
      childUpdates.push({ id: child.id, age: newChildAge });
      if (newChildAge === 18) {
        await sendNotification(
          player.id,
          {
            type: 'info',
            category: 'family',
            title: 'Child Turns 18',
            message: `One of your children has turned 18 and is now an adult!`,
          },
          io,
        );
      }
    }

    // g. Age pets — 50% death chance in death age range
    const petUpdates: Array<{ id: string; age: number; isAlive: boolean }> = [];
    for (const pet of player.pets) {
      if (!pet.isAlive) continue;
      const newPetAge = pet.age + 1;
      let isAlive = true;
      if (newPetAge >= pet.deathAgeMin && newPetAge <= pet.deathAgeMax) {
        if (Math.random() < 0.5) {
          isAlive = false;
          await sendNotification(
            player.id,
            {
              type: 'warning',
              category: 'family',
              title: 'Pet Passed Away',
              message: `Your ${pet.type} pet has passed away at age ${newPetAge}.`,
            },
            io,
          );
        }
      }
      petUpdates.push({ id: pet.id, age: newPetAge, isAlive });
    }

    // Grant annual lemons for pet ownership and home solar panels.
    const alivePetsAfterRolls = petUpdates.filter((p) => p.isAlive).length;
    const petLemons = calculatePetLemons(alivePetsAfterRolls);
    const improvements = Array.isArray(activeHousingRecord?.improvements)
      ? activeHousingRecord.improvements as { type: string }[] : [];
    const solarLemons = annualSolarLemons(improvements);
    const annualLemons = petLemons + solarLemons;

    if (annualLemons > 0) {
      const sessionForPitcher = await prisma.gameSession.findUnique({
        where: { id: sessionId },
        select: { pitcherCurrentLemons: true, pitcherContributionsByPlayer: true },
      });
      if (sessionForPitcher) {
        const contributions = (sessionForPitcher.pitcherContributionsByPlayer ?? {}) as Record<string, number>;
        contributions[player.id] = (contributions[player.id] ?? 0) + annualLemons;
        await prisma.$transaction([
          prisma.player.update({
            where: { id: player.id },
            data: { totalLemonsEarned: { increment: annualLemons } },
          }),
          prisma.gameSession.update({
            where: { id: sessionId },
            data: {
              pitcherCurrentLemons: { increment: annualLemons },
              pitcherContributionsByPlayer: contributions,
            },
          }),
        ]);
      }
    }

    // h. Roll for grandchildren (children aged 25-40)
    const eligibleChildren = player.children.filter((c: { age: number; id: string; childrenCount: number; hasChildren: boolean }) => c.age >= 25 && c.age <= 40);
    const eligibleCount = eligibleChildren.length;
    if (eligibleCount > 0) {
      const roll = Math.floor(Math.random() * 5) + 1; // 1-5
      if (roll <= eligibleCount) {
        // Pick a random eligible child
        const luckyChild = eligibleChildren[Math.floor(Math.random() * eligibleChildren.length)];
        if (luckyChild) {
          await prisma.child.update({
            where: { id: luckyChild.id },
            data: {
              childrenCount: luckyChild.childrenCount + 1,
              hasChildren: true,
            },
          });
          await sendNotification(
            player.id,
            {
              type: 'success',
              category: 'family',
              title: 'You Have a Grandchild!',
              message: 'Congratulations! One of your children has welcomed a new baby.',
            },
            io,
          );
        }
      }
    }

    let spouseFiledForDivorce = false;

    // i. Annual marriage compatibility + trait gains (married players only)
    if (player.maritalStatus === 'married') {
      const compat = await prisma.marriageCompatibility.findUnique({
        where: { playerId: player.id },
      });

      if (compat) {
        const debtStressHistory = (compat.debtStressHistory as boolean[]) ?? [];
        const familyActionHistory = (compat.familyActionHistory as number[]) ?? [];

        // Count family actions done this year from action history
        const familyActionsThisYear = await prisma.actionHistory.findMany({
          where: {
            playerId: player.id,
            year: session.currentYear,
            action: { OR: [
              { category: { array_contains: 'family' } },
              { costFormula: { in: FAMILY_MEMBER_COST_FORMULAS }, name: { not: 'Spend Money on Grandkids' } },
            ] },
          },
        });
        const familyActionCount = familyActionsThisYear.reduce((sum, ah) => sum + ah.count, 0);

        // Determine if player had debt stress this year (any outstanding loans)
        const loans = await prisma.loan.findMany({ where: { playerId: player.id } });
        const hadDebtStress = loans.length > 0 && loans.some((l) => l.currentBalance > 0);

        // Update rolling histories (keep last 2 years)
        const newDebtStressHistory = [...debtStressHistory, hadDebtStress].slice(-2);
        const newFamilyActionHistory = [...familyActionHistory, familyActionCount].slice(-2);

        const hasKidsUnder18 = player.children.some((c) => c.age < 18);
        const compatibilityInput = {
          year: session.currentYear,
          debtStressHistory: newDebtStressHistory,
          familyActionHistory: newFamilyActionHistory,
          hasKidsUnder18,
          currentStress: player.stress,
          compassion: newTraits.compassion ?? 0,
          patience: newTraits.patience ?? 0,
          stressTolerance: newTraits.stressTolerance ?? 0,
          communication: newTraits.communication ?? 0,
        };
        const compatScore = calculateMarriageCompatibility(compatibilityInput);
        const lowFactors = marriageCompatibilityLowFactors(compatibilityInput);

        const yearlyScores = (compat.yearlyScores as Record<number, number>) ?? {};
        yearlyScores[session.currentYear] = compatScore;
        const previousScore = yearlyScores[session.currentYear - 1];
        const warning = player.divorceEffectiveYear !== null
          ? { action: 'none' as const, deadlineYear: compat.divorceWarningDeadlineYear }
          : evaluateCompatibilityWarning({
              currentScore: compatScore,
              previousScore: typeof previousScore === 'number' ? previousScore : null,
              currentYear: session.currentYear,
              warningDeadlineYear: compat.divorceWarningDeadlineYear,
            });

        // Apply annual trait gains from marriage
        const compatRecord: MarriageCompatibilityRecord = {
          currentScore: compatScore,
          yearlyScores,
          debtStressHistory: newDebtStressHistory,
          familyActionHistory: newFamilyActionHistory,
          totalYearsMarried: compat.totalYearsMarried,
          communicationGained: compat.communicationGained,
          compassionGained: compat.compassionGained,
          patienceGained: compat.patienceGained,
        };

        const traitGainResult = applyMarriageTraitGains(
          {
            communication: newTraits.communication ?? 0,
            compassion: newTraits.compassion ?? 0,
            patience: newTraits.patience ?? 0,
          },
          compatRecord,
        );

        // Apply trait gains back to newTraits
        newTraits.communication = traitGainResult.communication;
        newTraits.compassion = traitGainResult.compassion;
        newTraits.patience = traitGainResult.patience;

        // Persist compatibility record
        await prisma.marriageCompatibility.update({
          where: { playerId: player.id },
          data: {
            currentScore: traitGainResult.updatedCompat.currentScore,
            yearlyScores: traitGainResult.updatedCompat.yearlyScores as any,
            debtStressHistory: traitGainResult.updatedCompat.debtStressHistory as any,
            familyActionHistory: traitGainResult.updatedCompat.familyActionHistory as any,
            totalYearsMarried: traitGainResult.updatedCompat.totalYearsMarried,
            communicationGained: traitGainResult.updatedCompat.communicationGained,
            compassionGained: traitGainResult.updatedCompat.compassionGained,
            patienceGained: traitGainResult.updatedCompat.patienceGained,
            divorceWarningDeadlineYear: warning.deadlineYear,
            lastScoreLowFactors: lowFactors as unknown as Prisma.InputJsonValue,
          },
        });

        if (warning.action === 'warn') {
          await sendNotification(player.id, {
            type: 'warning',
            category: 'family',
            title: 'Your Spouse Is Unhappy',
            message: 'Your spouse has told you they are unhappy and are thinking about divorce. You have two years to improve your relationship. If things do not improve, they may file for divorce.',
            persistent: true,
            actionRequired: true,
            actionUrl: '/actions',
          }, io);
        } else if (warning.action === 'clear') {
          await sendNotification(player.id, {
            type: 'success',
            category: 'family',
            title: 'Your Marriage Is Stronger',
            message: 'Your spouse no longer feels that divorce is the answer. Keep investing in your relationship.',
          }, io);
        } else if (warning.action === 'file') {
          spouseFiledForDivorce = true;
          await sendNotification(player.id, {
            type: 'error',
            category: 'family',
            title: 'Your Spouse Filed for Divorce',
            message: 'Your relationship did not improve enough. Your spouse has filed for divorce, which will be finalized next year.',
            persistent: true,
            actionRequired: true,
            actionUrl: '/finances',
          }, io);
        }
      }
    }

    // Persist all player updates
    await prisma.$transaction(async (tx) => {
      // Update player
      await tx.player.update({
        where: { id: player.id },
        data: {
          age: newAge,
          ...(dueBabies ? { expectedBabies: 0, birthDueYear: null } : {}),
          health: newHealth,
          maxHealth: newMaxHealth,
          temporaryHealthDebt: 0,
          stress: newStress,
          skills: newSkills,
          traits: newTraits,
          isRetired: isNowRetired,
          // Update spouse age and retirement status
          ...(updatedSpouse !== spouse
            ? { spouse: (updatedSpouse ?? Prisma.JsonNull) as Prisma.InputJsonValue }
            : {}),
          // Persist updated certifications (CPR expiry removals)
          certifications: updatedCertifications as unknown as Prisma.InputJsonValue,
          // Add pension income, deduct spouse CPR renewal charge, deduct internship pay reduction
          ...(pensionIncome > 0 || spousePensionIncome > 0 || spouseCprCharge > 0 || internshipPayDeduction > 0
            ? { money: { increment: pensionIncome + spousePensionIncome - spouseCprCharge - internshipPayDeduction } }
            : {}),
          yearComplete: false,
          unpaidLeavePayReduction: 0,
          ...(spouseFiledForDivorce
            ? { divorceEffectiveYear: session.currentYear + 1 }
            : {}),
          projectedIncome: employmentUpdates.reduce((sum, update) => {
            const employment = player.employments.find((e) => e.id === update.id);
            return update.isActive && employment
              ? sum + annualEmploymentPay(update.currentSalary, employment.isPartTime, employment.isSeasonal)
              : sum;
          }, 0),
          cardsReceivedThisYear: 0,
          // Reset internship flag for the new year
          ...({ didInternshipThisYear: false } as Record<string, unknown>),
          ...({ couchSurfYearsUsed: newCouchSurfYearsUsed } as Record<string, unknown>),
          // Update job health grace period
          jobHealthGracePeriod: newJobHealthGracePeriod,
        } as Parameters<typeof tx.player.update>[0]['data'],
      });

      // Update employments
      for (const eu of employmentUpdates) {
        await tx.employment.update({
          where: { id: eu.id },
          data: {
            currentSalary: eu.currentSalary,
            yearsOfService: eu.yearsOfService,
            consecutiveMissedRaiseYears: eu.consecutiveMissedRaiseYears,
            isActive: eu.isActive,
            endReason: eu.endReason,
            endAge: eu.endAge,
            ptoRemaining: eu.ptoRemaining,
            unpaidTimeOffRemaining: eu.unpaidTimeOffRemaining,
            healthGracePeriodYear: eu.healthGracePeriodYear,
            ...({ ptoUsed: eu.ptoUsed } as Record<string, unknown>),
          } as Parameters<typeof tx.employment.update>[0]['data'],
        });
      }

      // Update education progress
      for (const eu of educationUpdates) {
        await tx.education.update({
          where: { id: eu.id },
          data: {
            creditsCompleted: eu.creditsCompleted,
            graduated: eu.graduated,
            graduationAge: eu.graduationAge,
            isActive: eu.isActive,
            // Clear surplus scholarship money on graduation — can't use it after graduating
            ...(eu.clearScholarships ? { scholarships: [] } : {}),
          },
        });
      }

      // Update children ages
      for (const cu of childUpdates) {
        await tx.child.update({ where: { id: cu.id }, data: { age: cu.age } });
      }
      if (newborns) {
        await tx.child.createMany({ data: Array.from({ length: newborns }, () => ({ playerId: player.id, age: 0, isAdopted: false })) });
      }

      // Update pets
      for (const pu of petUpdates) {
        await tx.pet.update({ where: { id: pu.id }, data: { age: pu.age, isAlive: pu.isAlive } });
      }

      // Increment vehicle ownership ages (for depreciation calculations)
      const vehicleOwnerships = await tx.vehicleOwnership.findMany({
        where: { playerId: player.id, endAge: null },
      });
      for (const vo of vehicleOwnerships) {
        await tx.vehicleOwnership.update({
          where: { id: vo.id },
          data: { yearsOwned: (vo.yearsOwned ?? 0) + 1 },
        });
      }

      // Increment housing ownership ages (for appreciation calculations)
      const housingOwnerships = await tx.housingOwnership.findMany({
        where: { playerId: player.id, endAge: null },
      });
      for (const ho of housingOwnerships) {
        await tx.housingOwnership.update({
          where: { id: ho.id },
          data: { yearsLived: (ho.yearsLived ?? 0) + 1 },
        });
      }
    });

    if (dueBabies) {
      const { notifyBirthResult } = await import('./notifications');
      await notifyBirthResult(player.id, { born: newborns, stillborn: dueBabies - newborns, miscarried: 0 }, io);
    }

    // Death probability check — 20% chance of dying when health <= 5% (Req 16.6)
    // Run after the transaction so the updated health is persisted first.
    if (newHealth <= 5 && Math.random() < 0.2) {
      await handlePlayerDeath(player.id, sessionId, io);
      // Skip further per-player processing — player is now deceased
      continue;
    }

    // Notify player of pension income if any
    if (pensionIncome > 0) {
      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'year',
          title: 'Pension Payment Received',
          message: `You received $${moneyText(pensionIncome)} in pension income this year.`,
        },
        io,
      );
    }

    // Notify player of spouse pension income if any
    if (spousePensionIncome > 0) {
      await sendNotification(
        player.id,
        {
          type: 'success',
          category: 'year',
          title: "Spouse's Pension Payment Received",
          message: `Your spouse received $${moneyText(spousePensionIncome)} in pension income this year.`,
        },
        io,
      );
    }

    // Notify player of internship pay reduction if applicable
    if (didInternship && internshipPayDeduction > 0) {
      await sendNotification(
        player.id,
        {
          type: 'info',
          category: 'job',
          title: 'Internship Pay Reduction Applied',
          message: `Your job pay was reduced by $${moneyText(internshipPayDeduction)} (25%) this year due to your internship.`,
        },
        io,
      );
    }
  }

  // 5. Apply inflation — catalog-wide first, then per-player salaries
  await applyGlobalCatalogInflation(newRates);
  for (const player of players) {
    await applyInflation(player.id, newRates);
  }

  // 6. Update tax brackets every 5 years
  let taxBrackets = (session.taxBrackets as unknown) as TaxBracket[];
  const nextYear = session.currentYear + 1;
  if (nextYear % 5 === 0 && taxBrackets.length > 0) {
    taxBrackets = shiftTaxBrackets(taxBrackets);
  }

  // Publish the year and its pending walkthroughs together. The deal can then
  // be retried independently without repeating aging, inflation, or settlement.
  const pitcher = await prisma.$transaction(async (tx) => {
    await tx.gameSession.update({
      where: { id: sessionId },
      data: { currentYear: nextYear, inflationRates: updatedInflationRates as any, taxBrackets: taxBrackets as any },
    });
    const result = await settleYearEndPitcher(tx, sessionId);
    if (result.outcome === 'ended') return result;

    const living = await tx.player.findMany({ where: { gameSessionId: sessionId, isAlive: true }, select: { id: true, age: true } });
    await tx.gameSession.update({
      where: { id: sessionId }, data: { pitcherYearlyGoal: living.reduce((sum, p) => sum + lemonsForAge(p.age), 0) },
    });
    const accepted = await tx.adoptionApplication.findMany({ where: { status: 'accepted', availableYear: { lte: nextYear },
      player: { gameSessionId: sessionId, isAlive: true } } });
    if (accepted.length) {
      const action = await tx.action.findUniqueOrThrow({ where: { name: 'Apply to Adopt Child' }, select: { id: true } });
      for (const application of accepted) {
        const playerId = application.playerId;
        const childAge = generateChildAge('0-2');
        await tx.adoptionApplication.update({ where: { id: application.id }, data: { status: 'completed', completedYear: nextYear } });
        await tx.child.create({ data: { playerId, age: childAge, isAdopted: true } });
        await tx.actionHistory.create({ data: { playerId, actionId: action.id, year: nextYear, totalTimeBlocks: 2, activityBlocks: 2 } });
        await rewardCompletedAdoption(tx, sessionId, playerId, childAge);
        await tx.notification.create({ data: { playerId, type: 'success', category: 'family', title: 'Adoption complete',
          message: `You adopted a child aged ${childAge}. Two activity blocks were used this year.` } });
      }
    }
    if (living.length) await tx.notification.createMany({ data: living.map(({ id }) => ({
      playerId: id, category: YEAR_OPENING_PENDING, type: 'info', title: 'Birthday walkthrough',
      message: String(nextYear), actionUrl: openingStartedAt.toISOString(), dismissedAt: new Date(), dismissible: false,
    })) });
    return result;
  });
  pitcher.broadcast?.();
  if (pitcher.outcome === 'ended') return;
  await checkAdoptionAvailability(sessionId, io);
  try {
    await finishPendingYearOpening(io, sessionId, nextYear);
  } catch (err) {
    // The walkthrough status request will resume the pending deal.
    console.error('[year-opening] Initial deal failed; the year is still pending', err);
  }
}
