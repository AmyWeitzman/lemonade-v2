/**
 * Action System Routes
 *
 * GET  /api/actions               — catalog with filters + sort
 * GET  /api/actions/search        — search by name/description
 * GET  /api/actions/cart/validate — validate proposed cart
 * POST /api/actions/execute       — execute actions (cart checkout)
 *
 * Requirements: Req 8, Req 22, Req 34
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authorize } from '../middleware/authorize';
import { validatePlayerAlive } from '../middleware/validatePlayerAlive';
import { getIO } from '../socket';
import { getActionTimeBudget, STAY_UP_LATE } from '../lib/actionTimeBudget';
import { COUCH_STRESS, COUCH_MOVING_BLOCKS } from '../lib/housingRules';
import { expandCheckoutBlocks } from '../lib/checkoutBlocks';
import { prepareEducationChange } from '../lib/educationCheckout';
import { academicBlockTarget, quoteAcademicAction } from '../lib/academicActions';
import { adoptPet, PET_ADOPTION_FEES, type PetSize } from '../lib/pets';
import { calculateAuditionSuccessChance } from '../lib/careers';
import { INTERNSHIP_ACTION, internshipWorkBlocks } from '../lib/internship';
import { annualEmploymentPay, canTakeMentalHealthLeave, MENTAL_HEALTH_DAY, unpaidLeavePay, validateTimeOff, type ActionBlockSplit } from '../lib/actionTime';
import { DIVORCE_ACTION, getDivorceQuote, quoteDivorceAction } from '../lib/divorce';
import { actionDeedReward, createActionDeedOpportunity } from '../lib/goodDeeds';
import { actionTimeBucket } from '../lib/timeAllocations';
import { adjustPitcherLemons } from '../lib/pitcher';
import {
  addWritingTimeBlocks,
  publishBook,
  addMusicRelease,
  addActingRole,
  hasUnpublishedBook,
  hasReleasedEPOrAlbum,
  hasReleasedAlbum,
  type WritingProgress,
  type MusicProgress,
  type ActingProgress,
} from '../lib/careerProgress';
import {
  checkActionEligibility,
  calculateActionCost,
  actionPay,
  priceActionForYear,
  checkFrequencyLimit,
  getSelectedOption,
  resolveActionEffects,
  actionRequiresPTO,
  rollConditionalAction,
  ActionRow,
  PlayerForEligibility,
  ActionHistoryRecord,
} from '../lib/actions';
import { grantCertification, checkCertificationExpiry, hasCertification } from '../lib/certifications';
import { acquireHousing } from '../lib/housingActions';
import { acquireVehicle } from '../lib/vehicleActions';
import {
  GET_HOUSING_ACTION,
  GET_TRANSPORT_ACTION,
  isAcquisitionAction,
  resolveGetHousing,
  resolveGetTransportation,
  type ResolveHousingResult,
  type ResolveVehicleResult,
} from '../lib/acquisitionActions';
import { calculateAnnualHousingCosts, calculateRemodelValueIncrease, calculatePoolCost, SOLAR_PANELS_VALUE_INCREASE, type HousingRow, type HomeImprovement } from '../lib/housing';
import { calculateAnnualVehicleCosts, hasMechanicBenefit, type VehicleRow } from '../lib/vehicles';
import { checkJobEligibility, checkBikeRestriction, continuingEducationNeeded, getJobBenefits, type JobRow } from '../lib/jobs';
import { checkEduEligibility, checkScholarshipEligibility, type EduProgramRow } from '../lib/education';
import {
  HIGH_STRESS_THRESHOLD,
  COMPATIBILITY_RECOMMENDATION_REASON,
  compatibilityActionNames,
} from '../lib/actionGuidanceRules';
import type { InflationRates } from '../lib/inflation';
import type { ParentContributions } from '../lib/playerInit';
import { getCapacityIssues, getHouseholdVehicles, getRequiredActions, type RequiredAction } from '../lib/actionRequirements';
import { rollConception, TRY_FOR_CHILD_ACTION } from '../lib/expectedBirths';
import { notifyConceptionResult } from '../lib/notifications';
import { getFinancialCushion } from '../lib/financialCushion';
import { Prisma } from '@prisma/client';

const router = Router();

// ─── Prisma query helper ──────────────────────────────────────────────────────

type FullPlayer = NonNullable<Awaited<ReturnType<typeof fetchFullPlayer>>>;

// Extended player type that includes fields added after last Prisma client generation
interface ExtendedPlayer extends FullPlayer {
  childcarePlan: string;
  temporaryHealthDebt: number;
  employments: Array<
    FullPlayer['employments'][number] & { chosenLocation: string }
  >;
}

async function fetchFullPlayer(userId: string, gameSessionId: string) {
  return prisma.player.findUnique({
    where: { userId_gameSessionId: { userId, gameSessionId } },
    include: {
      educations: { include: { program: true } },
      housingOwnerships: { include: { housing: true } },
      employments: { include: { job: true } },
      children: true,
      pets: true,
      vehicleOwnerships: { include: { vehicle: true } },
    },
  });
}

function asExtended(player: FullPlayer): ExtendedPlayer {
  return player as unknown as ExtendedPlayer;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Format a dollar amount for player-facing messages: thousands separators, and
 * cents only when the amount isn't a whole number (e.g. "$1,300" or "$1,172.50").
 */
function formatMoney(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  return (
    '$' +
    rounded.toLocaleString('en-US', {
      minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
      maximumFractionDigits: 2,
    })
  );
}

function buildEligibilityPlayer(player: FullPlayer, currentYear?: number): PlayerForEligibility {
  const p = asExtended(player);
  
  // Check career progress for eligibility flags
  const writingProgress = p.writingProgress as WritingProgress | null;
  const musicProgress = p.musicProgress as MusicProgress | null;
  
  return {
    age: p.age,
    health: p.health,
    skills: p.skills as Record<string, number>,
    traits: p.traits as Record<string, number>,
    certifications: p.certifications,
    currentYear: currentYear ?? 0,
    isRetired: p.isRetired,
    location: p.location,
    educations: p.educations.map((e) => ({
      isActive: e.isActive,
      graduated: e.graduated,
      programType: e.program.type,
      programName: e.program.name,
    })),
    housingOwnerships: p.housingOwnerships.map((h) => ({
      endAge: h.endAge,
      housingName: h.housing.name,
      improvements: h.improvements,
    })),
    employments: p.employments.map((e) => ({
      isActive: e.isActive,
      job: { title: e.job.title },
      ptoRemaining: e.ptoRemaining,
      unpaidTimeOffRemaining: e.unpaidTimeOffRemaining,
      isSeasonal: e.isSeasonal,
    })),
    children: p.children.map((c) => ({
      age: c.age,
      hasChildren: c.hasChildren,
    })),
    vehicleOwnerships: p.vehicleOwnerships.map((v) => ({
      endAge: v.endAge,
      vehicle: { type: v.vehicle.type, passengerCapacity: v.vehicle.passengerCapacity },
    })),
    // Add career progress flags
    playerFlags: {
      hasUnpublishedBook: hasUnpublishedBook(writingProgress),
      hasReleasedEPOrAlbum: hasReleasedEPOrAlbum(musicProgress),
      hasReleasedAlbum: hasReleasedAlbum(musicProgress),
      writeABookTimeBlocksCompleted: (writingProgress?.currentBookTimeBlocks ?? 0) >= 20,
    },
  };
}

function getFamilySize(player: FullPlayer): number {
  let size = 1;
  if (player.maritalStatus === 'married') size += 1;
  size += player.children.filter((c) => c.age < 18).length;
  return size;
}

function getSeniorPricing(player: FullPlayer): { seniorCount: number } {
  const spouseAge = (player.spouse as { age?: number } | null)?.age ?? 0;
  return {
    seniorCount: (player.age >= 65 ? 1 : 0) + (player.maritalStatus === 'married' && spouseAge >= 65 ? 1 : 0),
  };
}

const GRANDKID_ACTIONS = ['Spend Time with Grandkids', 'Spend Money on Grandkids'];
const GRANDKID_HEALTH_CAP = 10;
const TAXABLE_INCOME_ACTIONS = new Set(['Tutor', 'Babysit', 'Be a Lifeguard', 'Teach Summer Courses']);

function getActiveJobTitles(player: FullPlayer): string[] {
  return player.employments.filter((e) => e.isActive).map((e) => e.job.title);
}

/** Purchase price / years owned of the player's current active home, for percent-of-home-value costs. */
function getHomeValueContext(player: FullPlayer): { originalHomeValue: number; yearsOwned: number } {
  const activeHome = player.housingOwnerships.find((h) => h.endAge === null);
  return {
    originalHomeValue: activeHome?.purchasePrice ?? 0,
    yearsOwned: activeHome?.yearsLived ?? 0,
  };
}

function playerHasBike(player: FullPlayer): boolean {
  return player.vehicleOwnerships.some(
    (v) => v.endAge === null && v.vehicle.type === 'bike',
  );
}

/** Actions the player MUST do this year (get housing / transportation). */
function computeRequiredActions(player: FullPlayer, currentYear: number): RequiredAction[] {
  const activeHousing = player.housingOwnerships.find((h) => h.endAge === null);
  const pc = player.parentContributions as ParentContributions | null;
  return getRequiredActions({
    currentYear,
    activeHousingType: activeHousing?.housing?.type ?? null,
    activeHousingLimits: activeHousing?.housing,
    household: player,
    householdVehicles: getHouseholdVehicles(player),
    parentMaxAge: pc ? pc.maxParentAge : undefined,
    age: player.age,
    couchSurfYearsUsed:
      (player as unknown as { couchSurfYearsUsed?: number }).couchSurfYearsUsed ?? 0,
    hasVehicle: player.vehicleOwnerships.some((o) => o.endAge === null && !o.isSpouseVehicle),
    player,
  });
}

/** Annual rent of the cheapest rental in the catalog (for couch-surf eligibility). */
async function getCheapestRentAnnual(): Promise<number> {
  const rentals = await prisma.housing.findMany({
    where: { isRental: true, rentPerYear: { gt: 0 } },
    select: { rentPerYear: true },
  });
  return rentals.reduce(
    (m, r) => Math.min(m, r.rentPerYear ?? Number.POSITIVE_INFINITY),
    Number.POSITIVE_INFINITY,
  );
}

function calculateLemonsEarned(
  action: ActionRow,
  timeBlocks: number,
  effectsOverride?: Record<string, unknown>,
): number {
  const effects = effectsOverride ?? ((action.effects ?? {}) as Record<string, unknown>);
  let lemons = 0;
  if (typeof effects.lemons === 'number') lemons += effects.lemons;
  if (typeof effects.lemonsPerBlock === 'number') lemons += effects.lemonsPerBlock * timeBlocks;
  if (typeof effects.lemonsPerTrip === 'number') lemons += effects.lemonsPerTrip;
  return lemons;
}

function calculateHealthDelta(
  action: ActionRow,
  timeBlocks: number,
  effectsOverride?: Record<string, unknown>,
): { temporary: number; permanent: number } {
  const effects = effectsOverride ?? ((action.effects ?? {}) as Record<string, unknown>);
  let temporary = 0;
  let permanent = 0;
  if (typeof effects.health === 'number') temporary += effects.health;
  if (typeof effects.healthTemp === 'number') temporary += effects.healthTemp;
  if (typeof effects.healthPerm === 'number') permanent += effects.healthPerm;
  if (typeof effects.healthPerBlock === 'number') temporary += effects.healthPerBlock * timeBlocks;
  return { temporary, permanent };
}

function calculateStressDelta(
  action: ActionRow,
  timeBlocks: number,
  effectsOverride?: Record<string, unknown>,
  leaveBlocks = 0,
): number {
  const effects = effectsOverride ?? ((action.effects ?? {}) as Record<string, unknown>);
  let stress = 0;
  if (typeof effects.stress === 'number') stress += effects.stress;
  if (typeof effects.stressPerBlock === 'number') stress += effects.stressPerBlock * timeBlocks;
  if (typeof effects.stressPerTrip === 'number') stress += effects.stressPerTrip;
  if (typeof effects.stressPerPTOBlock === 'number') stress += effects.stressPerPTOBlock * leaveBlocks;
  return stress;
}

function calculateAttributeGains(
  action: ActionRow,
  timeBlocks: number,
  effectsOverride?: Record<string, unknown>,
  children: { age: number }[] = [],
): { skills: Record<string, number>; traits: Record<string, number> } {
  const effects = effectsOverride ?? ((action.effects ?? {}) as Record<string, unknown>);
  const skills: Record<string, number> = {};
  const traits: Record<string, number> = {};

  const SKILL_KEYS = ['math', 'science', 'art', 'music', 'writing', 'analysis', 'homeRepair', 'technology'];
  const TRAIT_KEYS = [
    'bravery', 'perseverance', 'charisma', 'compassion', 'creativity', 'organization',
    'patience', 'caution', 'sociability', 'stressTolerance', 'goodWithKids', 'physicalAbility', 'communication',
  ];

  for (const [key, val] of Object.entries(effects)) {
    const kidBonus = /^goodWithKidsIfKidsUnder(\d+)(PerTrip)?$/.exec(key);
    if (kidBonus && typeof val === 'number' && children.some(({ age }) => age < Number(kidBonus[1]))) {
      const flat = kidBonus[2] || ['Go to the Zoo', 'Go to the Aquarium', 'Go Kayaking'].includes(action.name);
      traits.goodWithKids = (traits.goodWithKids ?? 0) + val * (flat ? 1 : timeBlocks);
    }
    const perBlockMatch = key.match(/^(\w+)PerBlock$/);
    if (perBlockMatch) {
      const attr = perBlockMatch[1]!;
      const amount = typeof val === 'number' ? val * timeBlocks : 0;
      if (SKILL_KEYS.includes(attr)) skills[attr] = (skills[attr] ?? 0) + amount;
      else if (TRAIT_KEYS.includes(attr)) traits[attr] = (traits[attr] ?? 0) + amount;
    }
    if (SKILL_KEYS.includes(key) && typeof val === 'number') {
      skills[key] = (skills[key] ?? 0) + val;
    }
    if (TRAIT_KEYS.includes(key) && typeof val === 'number') {
      traits[key] = (traits[key] ?? 0) + val;
    }
  }

  return { skills, traits };
}

/**
 * Resolve the authoritative activity/PTO blocks for a cart item. When the
 * selected option defines its own timeBlocks (e.g. Study Abroad's sightseeing
 * variants), that value wins over whatever the client submitted so cost/time
 * can't be desynced from the chosen variant.
 */
function resolveCartItemBlocks(
  action: ActionRow,
  item: { timeBlocks: number; ptoBlocks?: number; unpaidBlocks?: number; schoolBreakBlocks?: number; selectedOption?: string },
): ActionBlockSplit {
  if (action.name === GET_TRANSPORT_ACTION && action.maxTimeBlocks === 0) {
    return { activityBlocks: 0, ptoBlocks: 0, unpaidBlocks: 0, schoolBreakBlocks: 0 };
  }
  const opt = getSelectedOption(action, item.selectedOption);
  const ptoBlocks = item.ptoBlocks ?? 0;
  const unpaidBlocks = item.unpaidBlocks ?? 0;
  const schoolBreakBlocks = item.schoolBreakBlocks ?? 0;
  const leave = ptoBlocks + unpaidBlocks + schoolBreakBlocks;
  const activityBlocks =
    opt?.timeBlocks !== undefined
      ? Math.max(0, opt.timeBlocks - leave)
      : item.timeBlocks;
  return { activityBlocks, ptoBlocks, unpaidBlocks, schoolBreakBlocks };
}

function totalBlocks(split: ActionBlockSplit): number {
  return split.activityBlocks + split.ptoBlocks + split.unpaidBlocks + split.schoolBreakBlocks;
}

function validateItemBlocks(action: ActionRow, player: PlayerForEligibility, split: ActionBlockSplit, selectedOption?: string): string[] {
  const errors = validateTimeOff(action, player, split);
  const optionBlocks = getSelectedOption(action, selectedOption)?.timeBlocks;
  if (optionBlocks !== undefined && totalBlocks(split) !== optionBlocks) errors.push(`${action.name}: invalid time for this option`);
  return errors;
}

/** Resolve the authoritative cost for a cart item, honoring a selected option's fixed cost override. */
function resolveCartItemCost(
  action: ActionRow,
  item: { selectedOption?: string },
  costInput: Omit<Parameters<typeof calculateActionCost>[0], 'action'>,
): number {
  if (action.name === 'Remodel Home' || action.name === 'Donate to Charity') return readDollarAmount(item.selectedOption) ?? 0;
  if (action.name === 'Spend Money on Grandkids') {
    const count = (action.effects as { grandchildCount?: number } | null)?.grandchildCount ?? 0;
    return count * (readDollarAmount(item.selectedOption) ?? 0);
  }
  if (action.name === 'Adopt a Pet') return item.selectedOption === 'small' || item.selectedOption === 'large' ? PET_ADOPTION_FEES[item.selectedOption] : 0;
  const opt = getSelectedOption(action, item.selectedOption);
  if (opt?.cost !== undefined) return Math.round(opt.cost);
  return calculateActionCost({ action, ...costInput });
}

function quotePublicTransit(action: ActionRow, type?: string): ActionRow {
  return action.name === GET_TRANSPORT_ACTION && type === 'public_transit'
    ? { ...action, minTimeBlocks: 0, maxTimeBlocks: 0, timeBlockIncrement: null,
      effects: { ...(action.effects as Record<string, unknown>), stress: 0 } }
    : action;
}

function readDollarAmount(value?: string): number | null {
  const amount = Number(value);
  return value && /^\d+$/.test(value) && Number.isSafeInteger(amount) && amount > 0 && amount <= 2_147_483_647 ? amount : null;
}

function validateActionPurchase(action: ActionRow, selectedOption: string | undefined, player: FullPlayer): string | null {
  if (action.name === 'Donate to Charity' && !readDollarAmount(selectedOption)) return 'Enter a positive whole-dollar donation.';
  if (action.name === 'Spend Money on Grandkids') {
    const amount = readDollarAmount(selectedOption) ?? 0;
    const count = (action.effects as { grandchildCount?: number } | null)?.grandchildCount ?? 0;
    return amount >= 20 && count > 0 && amount * count <= 2_147_483_647
      ? null : 'Enter at least $20 per grandchild, within the maximum total cost.';
  }
  if (!['Install a Pool', 'Install Solar Panels', 'Remodel Home'].includes(action.name)) return null;
  const home = player.housingOwnerships.find((h) => h.endAge === null);
  if (!home || home.isRental) return 'Home improvements require an owned home.';
  if (action.name === 'Remodel Home' && !readDollarAmount(selectedOption)) return 'Enter a positive whole-dollar remodel amount.';
  return null;
}

const EDUCATION_CHECKOUT = ['Pursue Education', 'Change Major', 'Drop Out of School', 'Change School Full-Time/Part-Time', 'Apply for Scholarships'];
const CHILDCARE_PLANS = ['none', 'year_ft', 'year_pt', 'year_pt_summer_ft', 'summer_ft', 'summer_pt'];

function quotePlayerAction(action: ActionRow, player: FullPlayer): ActionRow {
  if (action.name === 'Travel Locally') return { ...action, costFormula: 'per_person', minTimeBlocks: 2, maxTimeBlocks: 2 };
  if (action.name === 'Travel Domestically' || action.name === 'Travel Internationally') {
    const effects = (action.effects ?? {}) as Record<string, unknown>;
    const boarding = (effects.petBoarding ?? {}) as { smallPet?: number; largePet?: number };
    const tripSurcharge = player.pets.reduce((cost, pet) => !pet.isAlive ? cost : cost +
      (pet.type === 'large' ? boarding.largePet ?? 0 : boarding.smallPet ?? 0), 0);
    return { ...action, effects: { ...effects, tripSurcharge } };
  }
  if (action.name === 'Do Continuing Education') {
    const jobs = [...new Map(player.employments.map((entry) => [entry.jobId, entry.job])).values()];
    const options = jobs.flatMap((job) => {
      const timeBlocks = continuingEducationNeeded(job, player);
      return timeBlocks ? [{ value: job.id, label: `${job.title} (${timeBlocks} blocks)`, timeBlocks, cost: action.cost * timeBlocks }] : [];
    });
    return { ...action, userInput: { type: 'dropdown', label: 'Former job', options } };
  }
  if (['Spend Time with Grandkids', 'Spend Money on Grandkids'].includes(action.name)) {
    const grandchildCount = player.children.reduce((sum, child) => sum + child.childrenCount, 0);
    const effects: Record<string, unknown> = { ...(action.effects as Record<string, unknown>), grandchildCount, lemonsPerBlock: grandchildCount };
    if (!player.children.some((child) => child.age < 18)) delete effects.goodWithKidsPerBlock;
    return { ...action, effects, ...(action.name === 'Spend Money on Grandkids' ? { minTimeBlocks: 1, maxTimeBlocks: 60 } : {}) };
  }
  if (action.name === 'Apply to Adopt Child') return { ...action, userInput: { type: 'dropdown', label: 'Child age group',
    options: ['0-2', '3-9', '10-17'].map((age) => ({ value: age, label: `Ages ${age}` })),
  } };
  if (action.name === 'Adopt a Pet') return { ...action, userInput: { type: 'dropdown', label: 'Pet size', options: [
    { value: 'small', label: 'Small pet', cost: PET_ADOPTION_FEES.small },
    { value: 'large', label: 'Large pet', cost: PET_ADOPTION_FEES.large },
  ] } };
  if (action.name === 'Put Pet Up for Adoption') return { ...action, userInput: { type: 'dropdown', label: 'Choose your pet',
    options: player.pets.filter((pet) => pet.isAlive).map((pet, i) => ({ value: pet.id, label: `Pet ${i + 1}: ${pet.type}, age ${pet.age}` })),
  } };
  return quoteAcademicAction(action, player.educations.find((edu) => edu.isActive && !edu.graduated));
}

// ─── Validation Schemas ───────────────────────────────────────────────────────

const listActionsSchema = z.object({
  gameSessionId: z.string().min(1),
  category: z.string().optional(),
  stressImpact: z.enum(['positive', 'negative', 'neutral']).optional(),
  healthImpact: z.enum(['positive', 'negative', 'neutral']).optional(),
  maxCost: z.coerce.number().optional(),
  maxTimeBlocks: z.coerce.number().optional(),
  eligibleOnly: z.coerce.boolean().optional(),
  location: z.string().optional(),
  showAll: z.coerce.boolean().optional(), // Req 47.3: bypass player-location default filter
  goodDeed: z.coerce.boolean().optional(),
  seniorDiscount: z.coerce.boolean().optional(),
  ptoRequired: z.coerce.boolean().optional(),
  sort: z.enum(['lemons_per_tb', 'lemons_per_dollar', 'cost_per_tb', 'min_cost']).optional(),
});

const checkoutItemSchema = z.object({
  actionId: z.string().min(1),
  quantity: z.number().int().min(1).max(60).optional(),
  timeBlocks: z.number().int().min(0).max(60),
  ptoBlocks: z.number().int().min(0).max(60).default(0),
  unpaidBlocks: z.number().int().min(0).max(60).default(0),
  schoolBreakBlocks: z.number().int().min(0).max(60).default(0),
  selectedOption: z.string().optional(),
  selectedHousingId: z.string().optional(),
  housingLocation: z.enum(['city', 'suburb']).optional(),
  selectedVehicleId: z.string().optional(),
  educationProgramId: z.string().min(1).optional(),
  educationPartTime: z.boolean().optional(),
});
const executeActionsSchema = z.object({
  gameSessionId: z.string().min(1),
  checkoutKind: z.enum(['cart', 'express']).optional(),
  actions: z.array(checkoutItemSchema).min(1).max(200),
});

// Query-string transport: these arrive as JSON-encoded strings over GET, but may
// also be passed as real objects (e.g. from a JSON body), so accept either.
const jsonQueryRecord = <V extends z.ZodTypeAny>(valueSchema: V) =>
  z.preprocess((val) => {
    if (typeof val === 'string') {
      try {
        return JSON.parse(val);
      } catch {
        return val;
      }
    }
    return val;
  }, z.record(z.string(), valueSchema)).optional();

const validateCartSchema = z.object({
  gameSessionId: z.string().min(1),
  actionIds: z.array(z.string().min(1)).min(1).max(200),
  quantities: jsonQueryRecord(z.number().int().min(1).max(60)),
  activityBlocks: jsonQueryRecord(z.number().int().min(0).max(60)),
  ptoBlocks: jsonQueryRecord(z.number().int().min(0).max(60)),
  unpaidBlocks: jsonQueryRecord(z.number().int().min(0).max(60)),
  schoolBreakBlocks: jsonQueryRecord(z.number().int().min(0).max(60)),
  totalAllocations: z.boolean().optional(),
  selectedOptions: jsonQueryRecord(z.string()),
  // actionId -> chosen housing / vehicle id for "Get Housing" / "Get Transportation"
  selectedHousingIds: jsonQueryRecord(z.string()),
  housingLocations: jsonQueryRecord(z.string()),
  selectedVehicleIds: jsonQueryRecord(z.string()),
});

// ─── GET /api/actions ─────────────────────────────────────────────────────────

router.get('/', authorize, async (req: Request, res: Response): Promise<void> => {
  const result = listActionsSchema.safeParse(req.query);
  if (!result.success) {
    res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid query' });
    return;
  }

  const {
    gameSessionId,
    category,
    stressImpact,
    healthImpact,
    maxCost,
    maxTimeBlocks,
    eligibleOnly,
    location,
    goodDeed,
    seniorDiscount,
    ptoRequired,
    sort,
  } = result.data;

  try {
    const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
    if (!player) {
      res.status(404).json({ error: 'Player not found in this session' });
      return;
    }

    const allActions = (await prisma.action.findMany()) as unknown as ActionRow[];
    const session = await prisma.gameSession.findUnique({
      where: { id: gameSessionId },
      select: { currentYear: true },
    });
    const currentYear = session?.currentYear ?? 0;
    const eligPlayer = buildEligibilityPlayer(player, currentYear);
    const familySize = getFamilySize(player);
    const jobTitles = getActiveJobTitles(player);
    const hasBike = playerHasBike(player);
    const homeValueContext = getHomeValueContext(player);

    const divorce = await getDivorceQuote(player, currentYear);
    let actions = allActions.map((a) => quotePlayerAction(quoteDivorceAction(priceActionForYear(a, currentYear), divorce), player));

    if (category) {
      actions = actions.filter((a) => (a.category as string[]).includes(category));
    }

    if (seniorDiscount === true) {
      actions = actions.filter((a) => a.seniorDiscount);
    }

    if (ptoRequired === true) {
      actions = actions.filter((a) => {
        const reqs = (a.requirements ?? {}) as Record<string, unknown>;
        return (
          a.requiresPTO === true ||
          reqs.hasPTOOrUnpaidTimeBlocks === true ||
          reqs.hasPTODaysAvailable === true ||
          (typeof reqs.ptoOrUnpaidTimeBlocks === 'number' && reqs.ptoOrUnpaidTimeBlocks > 0)
        );
      });
    }

    if (goodDeed === true) {
      actions = actions.filter((a) => {
        const effects = (a.effects ?? {}) as Record<string, unknown>;
        return effects.isGoodDeedOpportunity === true;
      });
    }

    if (location) {
      actions = actions.filter((a) => {
        const reqs = (a.requirements ?? {}) as { location?: string };
        return !reqs.location || reqs.location === 'both' || reqs.location === location;
      });
    }

    if (maxCost !== undefined) {
      actions = actions.filter((a) => {
        const cost = calculateActionCost({
          action: a,
          timeBlocks: a.minTimeBlocks,
          familySize,
          ...getSeniorPricing(player),
          playerAge: player.age,
          playerJobTitles: jobTitles,
          hasInsurance: player.hasHealthInsurance,
          hasBike,
          ...homeValueContext,
        });
        return cost <= maxCost;
      });
    }

    if (maxTimeBlocks !== undefined) {
      actions = actions.filter((a) => a.minTimeBlocks <= maxTimeBlocks);
    }

    if (stressImpact) {
      actions = actions.filter((a) => {
        const delta = calculateStressDelta(a, a.minTimeBlocks);
        if (stressImpact === 'positive') return delta < 0;          // decreases stress
        if (stressImpact === 'neutral') return delta <= 0;          // does not increase stress
        if (stressImpact === 'negative') return delta > 0;
        return true;
      });
    }

    if (healthImpact) {
      actions = actions.filter((a) => {
        const { temporary, permanent } = calculateHealthDelta(a, a.minTimeBlocks);
        const total = temporary + permanent;
        if (healthImpact === 'positive') return total > 0;          // increases health
        if (healthImpact === 'neutral') return total >= 0;          // does not decrease health
        if (healthImpact === 'negative') return total < 0;
        return true;
      });
    }

    const annotated = actions.map((a) => {
      const eligResult = a.name === DIVORCE_ACTION && divorce.reason
         ? { eligible: false, reasons: [divorce.reason] } : checkCheckoutEligibility(a, player, eligPlayer);
      const cost = calculateActionCost({
        action: a,
        timeBlocks: a.minTimeBlocks,
        familySize,
        ...getSeniorPricing(player),
        playerAge: player.age,
        playerJobTitles: jobTitles,
        hasInsurance: player.hasHealthInsurance,
        hasBike,
        ...homeValueContext,
      });
      const lemons = calculateLemonsEarned(a, a.minTimeBlocks);
      return {
        ...a,
        requiresPTO: actionRequiresPTO(a, eligPlayer),
        eligible: eligResult.eligible,
             eligibilityReasons: eligResult.reasons,
             calculatedCost: cost,
         calculatedLemons: lemons,
        pay: actionPay((a.effects ?? {}) as Record<string, unknown>, eligPlayer.skills, eligPlayer.traits, jobTitles),
      };
    });

    const filtered = eligibleOnly ? annotated.filter((a) => a.eligible) : annotated;

    if (sort) {
      filtered.sort((a, b) => {
        const tbA = Math.max(a.minTimeBlocks, 1);
        const tbB = Math.max(b.minTimeBlocks, 1);
        const costA = Math.max(a.calculatedCost, 1);
        const costB = Math.max(b.calculatedCost, 1);
        switch (sort) {
          case 'lemons_per_tb':
            return b.calculatedLemons / tbB - a.calculatedLemons / tbA;
          case 'lemons_per_dollar':
            return b.calculatedLemons / costB - a.calculatedLemons / costA;
          case 'cost_per_tb':
            return costA / tbA - costB / tbB;
          case 'min_cost':
            return a.calculatedCost - b.calculatedCost;
          default:
            return 0;
        }
      });
    }

    res.json({ actions: filtered });
  } catch (err) {
    console.error('[actions/list]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/actions/search ──────────────────────────────────────────────────

router.get('/search', authorize, async (req: Request, res: Response): Promise<void> => {
  const q = (req.query.q as string | undefined)?.trim();
  const gameSessionId = req.query.gameSessionId as string | undefined;

  if (!q) {
    res.status(400).json({ error: 'q query parameter is required' });
    return;
  }

  try {
    const dbActions = await prisma.action.findMany({
      where: {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      },
    });

    const actions = dbActions as unknown as ActionRow[];

    if (gameSessionId && req.user) {
      const player = await fetchFullPlayer(req.user.userId, gameSessionId);
      if (player) {
        const sessionForYear = await prisma.gameSession.findUnique({
          where: { id: gameSessionId },
          select: { currentYear: true },
        });
        const eligPlayer = buildEligibilityPlayer(player, sessionForYear?.currentYear ?? 0);
        const familySize = getFamilySize(player);
        const jobTitles = getActiveJobTitles(player);
        const hasBike = playerHasBike(player);
        const homeValueContext = getHomeValueContext(player);

        const divorce = await getDivorceQuote(player, sessionForYear?.currentYear ?? 0);
        const annotated = actions.map((row) => {
            const a = quotePlayerAction(quoteDivorceAction(priceActionForYear(row, sessionForYear?.currentYear ?? 0), divorce), player);
          const eligResult = a.name === DIVORCE_ACTION && divorce.reason
            ? { eligible: false, reasons: [divorce.reason] } : checkCheckoutEligibility(a, player, eligPlayer);
          const cost = calculateActionCost({
            action: a,
            timeBlocks: a.minTimeBlocks,
            familySize,
            ...getSeniorPricing(player),
            playerAge: player.age,
            playerJobTitles: jobTitles,
            hasInsurance: player.hasHealthInsurance,
            hasBike,
            ...homeValueContext,
          });
          return {
            ...a,
            requiresPTO: actionRequiresPTO(a, eligPlayer),
            eligible: eligResult.eligible,
             eligibilityReasons: eligResult.reasons,
             calculatedCost: cost,
             pay: actionPay((a.effects ?? {}) as Record<string, unknown>, eligPlayer.skills, eligPlayer.traits, jobTitles),
           };
        });
        res.json({ actions: annotated });
        return;
      }
    }

    res.json({ actions });
  } catch (err) {
    console.error('[actions/search]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/actions/cart/validate ──────────────────────────────────────────

async function validateCart(req: Request, res: Response): Promise<void> {
    const bodyOrQuery = Object.keys(req.body ?? {}).length > 0 ? req.body : req.query;
    const result = validateCartSchema.safeParse(bodyOrQuery);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const {
      gameSessionId,
      actionIds,
      quantities,
      activityBlocks,
      ptoBlocks,
      unpaidBlocks,
      schoolBreakBlocks,
      totalAllocations,
      selectedOptions,
      selectedHousingIds,
      housingLocations,
      selectedVehicleIds,
    } = result.data;

    try {
      const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
      if (!player) {
        res.status(404).json({ error: 'Player not found in this session' });
        return;
      }

      const dbActions = await prisma.action.findMany({ where: { id: { in: actionIds } } });

      const session = await prisma.gameSession.findUnique({
        where: { id: gameSessionId },
        select: { currentYear: true, inflationRates: true },
      });
      const currentYear = session?.currentYear ?? 0;
      const divorce = await getDivorceQuote(player, currentYear);
      const actions = (dbActions as unknown as ActionRow[]).map((a) => quotePlayerAction(quoteDivorceAction(priceActionForYear(a, currentYear), divorce), player));
      const vehicleTypes = new Map((await prisma.vehicle.findMany({ where: { id: { in: Object.values(selectedVehicleIds ?? {}) } }, select: { id: true, type: true } })).map((v) => [v.id, v.type]));
      const cheapestRentAnnual = await getCheapestRentAnnual();
      const couchYears = (player as unknown as { couchSurfYearsUsed?: number }).couchSurfYearsUsed ?? 0;

      const eligPlayer = buildEligibilityPlayer(player, currentYear);
      const familySize = getFamilySize(player);
      const jobTitles = getActiveJobTitles(player);
      const hasBike = playerHasBike(player);
      const homeValueContext = getHomeValueContext(player);
      const timeBudget = await getActionTimeBudget(player, currentYear);
      let availableTimeBlocks = timeBudget.activityBlocks;
      const cartActionNamesForTime = actionIds.map((id) => actions.find((candidate) => candidate.id === id)?.name);
      if (cartActionNamesForTime.includes(INTERNSHIP_ACTION) && !player.didInternshipThisYear) {
        availableTimeBlocks += Math.min(timeBudget.breakdown.work, internshipWorkBlocks(player.employments));
      }
      availableTimeBlocks += Math.min(timeBudget.breakdown.sleep,
        cartActionNamesForTime.filter((name) => name === STAY_UP_LATE).length);
      // Affordability is based on actual cash on hand, not projected future income —
      // otherwise checkout could succeed and drive the player's real balance negative.
      const availableMoney = player.money;
      let totalTimeBlocks = 0;
      let totalPtoBlocks = 0;
      let totalUnpaid = 0;
      let mentalHealthUnpaid = 0;
      let totalBreak = 0;
      let totalCost = 0;
      const errors: string[] = [];
      const resolvedHousing: Array<Extract<ResolveHousingResult, { housing: HousingRow }>> = [];
      const resolvedVehicles: Array<Extract<ResolveVehicleResult, { vehicle: VehicleRow }>> = [];
      const requiredActions = computeRequiredActions(player, currentYear);
      const upgradeNames = new Set([...requiredActions, ...getBirthUpgradeAdvice(player, currentYear)].map((action) => action.actionName));

      for (const actionId of actionIds) {
        const listedAction = actions.find((a) => a.id === actionId);
        const action = listedAction && quotePublicTransit(listedAction, vehicleTypes.get(selectedVehicleIds?.[actionId] ?? ''));
        if (!action) {
          errors.push(`Action ${actionId} not found`);
          continue;
        }

        const qty = quantities?.[actionId] ?? 1;
        if (action.executionType === 'express') errors.push(`${action.name} requires Express Checkout. Remove it from the cart to continue.`);
        if (action.name === DIVORCE_ACTION && (divorce.reason || qty !== 1)) {
          errors.push(divorce.reason ?? 'Divorce can only be scheduled once.');
        }
        const selectedOption = selectedOptions?.[actionId];
        const improvementError = validateActionPurchase(action, selectedOption, player);
        if (improvementError) errors.push(improvementError);
        if (qty > 1 && ['Install a Pool', 'Install Solar Panels'].includes(action.name)) errors.push(`${action.name}: only one installation is allowed.`);
        const line = {
          timeBlocks: action.name === GET_TRANSPORT_ACTION && action.maxTimeBlocks === 0 ? 0 : activityBlocks?.[actionId] ?? action.minTimeBlocks, ptoBlocks: ptoBlocks?.[actionId],
          unpaidBlocks: unpaidBlocks?.[actionId], schoolBreakBlocks: schoolBreakBlocks?.[actionId], selectedOption,
        };
        const instances = totalAllocations ? expandCheckoutBlocks({ ...line, quantity: qty }) : [line];
        if (!instances) { errors.push(`${action.name}: invalid time-block allocation`); continue; }
        const splits = instances.map((instance) => resolveCartItemBlocks(action, instance));
        for (const split of splits) {
          const multiplier = totalAllocations ? 1 : qty;
          totalPtoBlocks += split.ptoBlocks * multiplier;
          totalUnpaid += split.unpaidBlocks * multiplier;
          if (action.name === MENTAL_HEALTH_DAY) mentalHealthUnpaid += split.unpaidBlocks * multiplier;
          totalBreak += split.schoolBreakBlocks * multiplier;
          totalTimeBlocks += split.activityBlocks * multiplier;
          errors.push(...validateItemBlocks(action, eligPlayer, split, selectedOption));
        }
        if ((action.userInput as { options?: unknown[] } | null)?.options?.length && !getSelectedOption(action, selectedOption)) {
          errors.push(`${action.name}: an option must be selected`);
        }

        const eligResult = checkCheckoutEligibility(action, player, eligPlayer);
        if (!eligResult.eligible) {
          errors.push(`${action.name}: ${eligResult.reasons[0]}`);
        }

        // "Get Housing" / "Get Transportation" — validate the chosen home / vehicle
        if (action.name === GET_HOUSING_ACTION) {
          const housing = selectedHousingIds?.[actionId]
            ? ((await prisma.housing.findUnique({ where: { id: selectedHousingIds[actionId] } })) as unknown as HousingRow | null)
            : null;
          const r = resolveGetHousing({
            housing,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            player: { ...(player as any), couchSurfYearsUsed: couchYears },
            cheapestRentAnnual,
            projectedIncome: player.projectedIncome,
            requestedLocation: housingLocations?.[actionId],
            inflationRates: (session?.inflationRates as unknown as InflationRates[]) ?? [],
            currentYear,
          });
          if ('error' in r) errors.push(r.error);
          else resolvedHousing.push(r);
        } else if (action.name === GET_TRANSPORT_ACTION) {
          const vehicle = selectedVehicleIds?.[actionId]
            ? ((await prisma.vehicle.findUnique({ where: { id: selectedVehicleIds[actionId] } })) as unknown as VehicleRow | null)
            : null;
          const r = resolveGetTransportation({
            vehicle,
            player: {
              age: player.age,
              location: player.location,
              maritalStatus: player.maritalStatus,
              children: player.children.map((c) => ({ age: c.age })),
              spouse: player.spouse,
              employments: player.employments.map((e) => ({
                isActive: e.isActive,
                job: { title: e.job.title, benefits: e.job.benefits },
              })),
              money: player.money,
              vehicleOwnerships: player.vehicleOwnerships.map((o) => ({
                id: o.id,
                endAge: o.endAge,
                isSpouseVehicle: o.isSpouseVehicle,
              })),
            },
          });
          if ('error' in r) errors.push(r.error);
          else resolvedVehicles.push(r);
        }

        const history = await prisma.actionHistory.findUnique({
          where: { playerId_actionId_year: { playerId: player.id, actionId, year: currentYear } },
        });
        const needsUpgrade = isAcquisitionAction(action.name) && upgradeNames.has(action.name);
        const freqError = checkFrequencyLimit(action, needsUpgrade ? null : history as ActionHistoryRecord | null, qty);
        if (freqError) errors.push(freqError);

        const cost = resolveCartItemCost(action, { selectedOption }, {
          timeBlocks: totalBlocks(splits[0]),
          familySize,
          ...getSeniorPricing(player),
          playerAge: player.age,
          playerJobTitles: jobTitles,
          hasInsurance: player.hasHealthInsurance,
          hasBike,
          ...homeValueContext,
        });

        totalCost += cost * qty;
      }

      // Reserve time blocks for required actions not yet in the cart.
      const cartActionNames = new Set(
        actionIds.map((id) => actions.find((a) => a.id === id)?.name).filter(Boolean) as string[],
      );
      const unmetRequired = requiredActions.filter((r) => !cartActionNames.has(r.actionName));
      const reservedBlocks = unmetRequired.reduce((s, r) => s + r.blocks, 0);
      const availablePto = timeBudget.ptoBlocks;
      if (totalPtoBlocks > availablePto) {
        errors.push(`This cart uses ${totalPtoBlocks} PTO blocks, but you only have ${availablePto} available.`);
      }

      if (totalUnpaid > timeBudget.unpaidBlocks) errors.push('Not enough unpaid leave for this cart.');
      if (mentalHealthUnpaid > timeBudget.mentalHealthLeaveBlocks) errors.push('Not enough scheduled work leave for your mental health day.');
      if (totalBreak > timeBudget.schoolBreakBlocks) errors.push('Not enough School Break blocks for this cart.');
      const movingBlocks = resolvedHousing.some((r) => r.housing.type === 'couch') ? COUCH_MOVING_BLOCKS : 0;
      if (movingBlocks && totalTimeBlocks + totalBreak + reservedBlocks + movingBlocks > availableTimeBlocks + timeBudget.schoolBreakBlocks) {
        errors.push('Moving onto a friend’s couch takes one additional activity block. Leave room for it before checking out.');
      }
      if (totalTimeBlocks > availableTimeBlocks || totalTimeBlocks + totalBreak + reservedBlocks > availableTimeBlocks + timeBudget.schoolBreakBlocks) {
        if (reservedBlocks > 0) {
          errors.push(
            `${reservedBlocks} time block${reservedBlocks === 1 ? ' is' : 's are'} set aside for a required action (${unmetRequired
              .map((r) => r.actionName)
              .join(', ')}). Remove something from your plan or add that action.`,
          );
        } else {
          errors.push(
            `This cart uses ${totalTimeBlocks} time blocks, but you only have ${availableTimeBlocks} available. Reduce or remove an item to continue.`,
          );
        }
      }
      // "Get Housing"/"Get Transportation" can't be done more than once a year.
      for (const actionId of actionIds) {
        const action = actions.find((a) => a.id === actionId);
        if (
          action &&
          (action.name === GET_HOUSING_ACTION || action.name === GET_TRANSPORT_ACTION) &&
          (quantities?.[actionId] ?? 1) > 1
        ) {
          errors.push(`${action.name} can only be done once per year.`);
        }
      }

      // Combined up-front cost: action costs + home purchase + vehicle purchase,
      // minus proceeds from selling the player's current owned home.
      const housingUpFront = resolvedHousing.reduce((s, r) => s + r.purchasePrice - r.saleProceeds, 0);
      const vehiclePurchase = resolvedVehicles.reduce((s, r) => s + r.purchasePrice, 0);
      const upFront = totalCost + Math.max(0, housingUpFront) + vehiclePurchase;
      if (Math.max(0, housingUpFront) + vehiclePurchase > 0) {
        if (upFront > availableMoney) {
          errors.push(
            `Your plan needs ${formatMoney(upFront)} up front (including the home / vehicle purchase). You have ${formatMoney(availableMoney)} — take a loan on the Finances page to cover the rest.`,
          );
        }
      } else if (totalCost > availableMoney) {
        errors.push(
          `This cart costs ${formatMoney(totalCost)}, but you only have ${formatMoney(availableMoney)}. Reduce or remove an item to continue.`,
        );
      }

      res.json({
        valid: errors.length === 0,
        totalTimeBlocks,
        availableTimeBlocks,
        totalCost: upFront,
        availableMoney,
        errors,
        requiredActions,
        reservedBlocks,
        movingBlocks,
      });
    } catch (err) {
      console.error('[actions/cart/validate]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
}

router.get('/cart/validate', authorize, validateCart);
router.post('/cart/validate', authorize, validateCart);

// ─── GET /api/actions/recommended ────────────────────────────────────────────
// Lightweight "you should probably do this" list for the Actions page.

async function findFinancialOptions(player: FullPlayer, currentYear: number, inflationRates: InflationRates[]): Promise<string[]> {
  const options: string[] = [];
  const activeJobs = player.employments.filter((e) => e.isActive);
  const currentPay = activeJobs.reduce((sum, e) => sum + annualEmploymentPay(e.currentSalary, e.isPartTime, e.isSeasonal), 0);
  if (!player.isRetired) {
    const jobs = (await prisma.job.findMany({ where: { baseSalary: { gt: 0 } } })) as unknown as JobRow[];
    const candidate = { ...player, skills: player.skills as Record<string, number>, traits: player.traits as Record<string, number>,
      certifications: Array.isArray(player.certifications) ? player.certifications.flatMap((cert) => {
        if (typeof cert === 'string') return [cert];
        if (cert && typeof cert === 'object' && !Array.isArray(cert) && typeof cert.type === 'string' && hasCertification(player, cert.type, currentYear)) {
          return [cert.type, cert.type.toUpperCase()];
        }
        return [];
      }) : [] };
    const otherJobs = jobs.filter((job) => !activeJobs.some((e) => e.jobId === job.id));
    const openBlocks = 40 - activeJobs.reduce((sum, e) => {
      const blocks = e.isSeasonal ? Math.ceil(e.job.timeBlocks / 4) : e.job.timeBlocks;
      return sum + (e.isPartTime ? Math.ceil(blocks / 2) : blocks);
    }, 0);
    const reachableJobs = otherJobs.filter((job) =>
      !checkBikeRestriction(job.location === 'both' ? player.location : job.location, player.location, player.vehicleOwnerships));
    if (reachableJobs.some((job) => {
      const canAddJob = openBlocks >= (job.partTime ? Math.ceil(job.timeBlocks / 2) : job.timeBlocks) &&
        (job.partTime || getJobBenefits(job.benefits, job).canBeSecondJob);
      return (canAddJob || annualEmploymentPay(job.baseSalary, !job.fullTime, false) > currentPay) &&
        checkJobEligibility(job, candidate).eligible;
    })) options.push('Find a Job');

    if (!player.educations.some((e) => e.isActive && !e.graduated)) {
      const graduated = new Set(player.educations.filter((e) => e.graduated).map((e) => e.programId));
      const degreeIds = new Set(reachableJobs.flatMap((job) => {
        const ids = job.requirements?.educationIds ?? [];
        return annualEmploymentPay(job.baseSalary, !job.fullTime, false) > currentPay && !ids.some((id) => graduated.has(id)) ? ids : [];
      }));
      if (degreeIds.size) {
        const programs = await prisma.educationProgram.findMany({ where: { id: { in: [...degreeIds] } } });
        if (programs.some((program) => checkEduEligibility(program as unknown as EduProgramRow, candidate).eligible)) {
          options.push('Pursue Education');
        }
      }
    }
  }

  const home = player.housingOwnerships.find((ownership) => ownership.endAge === null);
  if (home) {
    const annualHousingCost = (housing: HousingRow, isRental: boolean, improvements: HomeImprovement[] = []) =>
      calculateAnnualHousingCosts({ housing, isRental, occupants: getFamilySize(player), hasHomeInsurance: player.hasHomeInsurance, improvements }).total;
    const currentCost = annualHousingCost(home.housing, home.isRental, (home.improvements as unknown as HomeImprovement[]) ?? []);
    if (currentCost > 0) {
      const [homes, cheapestRentAnnual] = await Promise.all([prisma.housing.findMany(), getCheapestRentAnnual()]);
      const cheaper = homes.some((housing) => {
        if (housing.id === home.housingId || annualHousingCost(housing, housing.isRental) >= currentCost) return false;
        const location = housing.location === 'both' ? player.location : housing.location;
        if (checkBikeRestriction(location, player.location, player.vehicleOwnerships)) return false;
        return !('error' in resolveGetHousing({ housing, player, cheapestRentAnnual,
          projectedIncome: player.projectedIncome, requestedLocation: location, inflationRates, currentYear }));
      });
      if (cheaper) options.push(GET_HOUSING_ACTION);
    }
  }

  const ownership = player.vehicleOwnerships.find((v) => v.endAge === null && !v.isSpouseVehicle);
  if (ownership) {
    const isMechanic = hasMechanicBenefit(player);
    const currentCost = calculateAnnualVehicleCosts(ownership.vehicle, ownership.yearsOwned, isMechanic).total;
    if (currentCost > 0) {
      const vehicles = await prisma.vehicle.findMany();
      const cheaper = vehicles.some((vehicle) => vehicle.id !== ownership.vehicleId &&
        calculateAnnualVehicleCosts(vehicle, 0, isMechanic).total < currentCost &&
        !('error' in resolveGetTransportation({ vehicle, player })));
      if (cheaper) options.push(GET_TRANSPORT_ACTION);
    }
  }
  return options;
}

function getBirthUpgradeAdvice(player: FullPlayer, currentYear: number) {
  if (player.birthDueYear !== currentYear + 1 || player.expectedBabies <= 0) return [];
  const spouseLeaving = player.divorceEffectiveYear === currentYear + 1;
  return getCapacityIssues({
    household: player,
    activeHousingLimits: player.housingOwnerships.find((h) => h.endAge === null)?.housing,
    householdVehicles: getHouseholdVehicles(player, spouseLeaving),
  }, { babies: player.expectedBabies, spouseLeaving });
}

function checkCheckoutEligibility(action: ActionRow, player: FullPlayer, eligibility: PlayerForEligibility) {
  if (action.name === INTERNSHIP_ACTION && player.didInternshipThisYear) return { eligible: false, reasons: ['You already completed an internship this year.'] };
  if ((action.effects as { noProgramTimeQuote?: boolean } | null)?.noProgramTimeQuote) {
    return { eligible: false, reasons: ['This coursework is not offered in your program.'] };
  }
  if (action.name === 'Find Love' && (player.maritalStatus === 'married' || player.pendingMarriage)) {
    return { eligible: false, reasons: ['You are already married or have a wedding scheduled.'] };
  }
  if (action.name === 'Do Continuing Education' && !(action.userInput as { options?: unknown[] } | null)?.options?.length) {
    return { eligible: false, reasons: ['No former jobs currently require continuing education.'] };
  }
  if (action.name === 'Study Abroad') {
    const activeBachelors = player.educations.find((edu) => edu.isActive && !edu.graduated && edu.program.type === 'bachelors');
    const reasons: string[] = [];
    if ((eligibility.traits.organization ?? 0) < 60) reasons.push('Requires organization >= 60');
    if (activeBachelors?.startAge === player.age) reasons.push('Cannot study abroad in your first year of a bachelor’s program');
    if (reasons.length) return { eligible: false, reasons };
  }
  if (action.name === TRY_FOR_CHILD_ACTION) {
    const reason = player.maritalStatus !== 'married' ? 'You must be married to try for a child.'
      : player.age > 45 ? 'You must be 45 or younger to try for a child.'
      : player.expectedBabies > 0 ? 'You’re already expecting a child.' : null;
    if (reason) return { eligible: false, reasons: [reason] };
  }
  return checkActionEligibility(action, eligibility);
}

router.get('/recommended', authorize, async (req: Request, res: Response): Promise<void> => {
  const gameSessionId = req.query.gameSessionId as string | undefined;
  if (!gameSessionId) {
    res.status(400).json({ error: 'gameSessionId is required' });
    return;
  }
  try {
    const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
    if (!player) {
      res.status(404).json({ error: 'Player not found in this session' });
      return;
    }
    const session = await prisma.gameSession.findUnique({
      where: { id: gameSessionId },
      select: { currentYear: true, inflationRates: true },
    });
    const currentYear = session?.currentYear ?? 0;

    const recs: Array<{ id: string; label: string; reason: string; actionNames: string[]; to?: string }> = [];
    const catalog = await prisma.action.findMany() as unknown as ActionRow[];
    const eligibility = buildEligibilityPlayer(player, currentYear);
    const requiredNames = new Set(computeRequiredActions(player, currentYear).map((action) => action.actionName));
    const eligible = catalog.filter((action) => !requiredNames.has(action.name) && checkActionEligibility(action, eligibility).eligible);
    const birthAdvice = getBirthUpgradeAdvice(player, currentYear);
    for (const { actionName, reason } of birthAdvice) {
      if (!requiredNames.has(actionName) && catalog.some((action) => action.name === actionName)) {
        recs.push({ id: `birth:${actionName}`, label: actionName, reason, actionNames: [actionName] });
      }
    }
    const recommend = (id: string, label: string, reason: string, actions: ActionRow[]) => {
      if (actions.length) recs.push({ id, label, reason, actionNames: actions.map((action) => action.name) });
    };

    const enrollment = player.educations.find((education) => education.isActive && !education.graduated);
    if (enrollment) {
      const target = academicBlockTarget(enrollment.program.type, enrollment.isPartTime, eligibility.traits.perseverance ?? 0, eligibility.traits.organization ?? 0);
      recommend('schoolwork', 'Academic Actions', `Spend ${target} academic blocks this year for your full program skill and trait gains.`,
        eligible.filter((action) => (action.category as string[]).includes('schoolwork')));
    }

    if (player.stress >= HIGH_STRESS_THRESHOLD) {
      const leaveAvailable = player.employments.reduce((sum, employment) =>
        sum + (employment.isActive ? employment.ptoRemaining + (employment.isSeasonal ? 0 : employment.unpaidTimeOffRemaining) : 0), 0);
      recommend('stress', 'Lower Stress', `Stress is ${Math.round(player.stress)}%. High stress can harm health.`, eligible.filter((action) => {
        if (action.name === 'Relax') return false;
        const leave = action.allowsPTO ? Math.min(leaveAvailable, action.minTimeBlocks) : 0;
        return calculateStressDelta(action, action.minTimeBlocks) < 0 || calculateStressDelta(action, action.minTimeBlocks, undefined, leave) < 0;
      }));
    }

    if (player.health <= 40) {
      recommend('health', 'Improve Health', `Health is ${Math.round(player.health)}%. Build it back up.`, eligible.filter((action) => {
        const { temporary, permanent } = calculateHealthDelta(action, action.minTimeBlocks);
        return temporary + permanent > 0;
      }));
    }

    const cushion = await getFinancialCushion(player.id);
    if (cushion && cushion.difference < 0) {
      const options = await findFinancialOptions(player, currentYear, (session?.inflationRates as unknown as InflationRates[]) ?? []);
      const actionNames = eligible.filter((action) => options.includes(action.name)).map((action) => action.name);
      const current = cushion.current < 0 ? `-${formatMoney(-cushion.current)}` : formatMoney(cushion.current);
      recs.push({
        id: 'finances',
        label: 'Explore Financial Solutions',
        reason: `Next year your financial cushion would be ${current}. Based on your target, it is recommended you earn ${formatMoney(-cushion.difference)}.`,
        actionNames,
        to: actionNames.length ? undefined : '/finances',
      });
    }

    if (player.maritalStatus === 'married') {
      const compatibility = await prisma.marriageCompatibility.findUnique({ where: { playerId: player.id } });
      const warningDeadline = compatibility?.divorceWarningDeadlineYear;
      const warningActive = warningDeadline !== null && warningDeadline !== undefined && warningDeadline >= currentYear;
      if (compatibility && warningActive) {
        const lowFactors = Array.isArray(compatibility.lastScoreLowFactors)
          ? compatibility.lastScoreLowFactors.filter((factor): factor is string => typeof factor === 'string')
          : [];
        const actionNames = compatibilityActionNames(lowFactors, eligible);
        const eligibleNames = new Set(eligible.map((action) => action.name));

        if (lowFactors.includes('debt')) {
          const financialOptions = await findFinancialOptions(
            player,
            currentYear,
            (session?.inflationRates as unknown as InflationRates[]) ?? [],
          );
          for (const name of financialOptions) {
            if (eligibleNames.has(name)) actionNames.push(name);
          }
        }

        const uniqueActionNames = [...new Set(actionNames)];
        if (uniqueActionNames.length) {
          recs.push({
            id: 'compatibility',
            label: 'Improve Compatibility',
            reason: COMPATIBILITY_RECOMMENDATION_REASON,
            actionNames: uniqueActionNames,
          });
        } else if (lowFactors.includes('debt')) {
          recs.push({
            id: 'compatibility',
            label: 'Improve Compatibility',
            reason: COMPATIBILITY_RECOMMENDATION_REASON,
            actionNames: [],
            to: '/finances',
          });
        }
      }
    }

    // Expired CPR → renew it (needed for some jobs and actions).
    const cpr = eligible.filter((action) => action.name === 'Get CPR Certification');
    if (cpr.length && !hasCertification(player, 'cpr', currentYear)) {
      // Rollover removes expired CPR from the profile, so also check past renewals.
      const previouslyCertified = checkCertificationExpiry(player, currentYear).some((c) => c.type === 'cpr') ||
        await prisma.actionHistory.findFirst({ where: { playerId: player.id, actionId: cpr[0].id, year: { lt: currentYear } }, select: { actionId: true } });
      if (previouslyCertified) recommend('cpr', 'Renew CPR', 'Restore access to jobs and actions that need CPR.', cpr);
    }

    res.json({ recommendations: recs });
  } catch (err) {
    console.error('[actions/recommended]', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── POST /api/actions/execute ────────────────────────────────────────────────

export async function executeActions(req: Request, res: Response): Promise<void> {
    const result = executeActionsSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: result.error.errors[0]?.message ?? 'Invalid request' });
      return;
    }

    const { gameSessionId, checkoutKind } = result.data;
    const expanded = result.data.actions.map(expandCheckoutBlocks);
    if (expanded.some((items) => items === null)) {
      res.status(400).json({ error: 'Invalid time-block allocation' });
      return;
    }
    const cartItems = expanded.flatMap((items) => items ?? []);
    const middlewarePlayer = req.player!;

    if (middlewarePlayer.gameSessionId !== gameSessionId) {
      res.status(403).json({ error: 'Player does not belong to this session' });
      return;
    }

    try {
      const player = await fetchFullPlayer(req.user!.userId, gameSessionId);
      if (!player) {
        res.status(404).json({ error: 'Player not found' });
        return;
      }

      const session = await prisma.gameSession.findUnique({
        where: { id: gameSessionId },
        select: {
          currentYear: true,
          inflationRates: true,
          pitcherCurrentLemons: true,
          pitcherContributionsByPlayer: true,
          pitcherYearlyGoal: true,
        },
      });
      if (!session) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }

      const currentYear = session.currentYear;
      const eligPlayer = buildEligibilityPlayer(player, currentYear);
      const familySize = getFamilySize(player);
      const jobTitles = getActiveJobTitles(player);
      const hasBike = playerHasBike(player);
      const homeValueContext = getHomeValueContext(player);
      if (player.yearComplete) {
        res.status(400).json({ error: 'Your year is already complete.' });
        return;
      }
      const timeBudget = await getActionTimeBudget(player, currentYear);
      let availableTimeBlocks = timeBudget.activityBlocks;
      // Affordability is based on actual cash on hand, not projected future income —
      // otherwise checkout could succeed and drive the player's real balance negative.
      const availableMoney = player.money;

      // ── Pre-validate ──────────────────────────────────────────────────────

      const actionIds = cartItems.map((c) => c.actionId);
      const dbActions = await prisma.action.findMany({ where: { id: { in: actionIds } } });
      const divorce = await getDivorceQuote(player, currentYear);
      const activeEducation = player.educations.find((edu) => edu.isActive && !edu.graduated);
      const actionMap = new Map(
        (dbActions as unknown as ActionRow[]).map((a) => [a.id, quotePlayerAction(quoteDivorceAction(priceActionForYear(a, currentYear), divorce), player)]),
      );
      const selectedVehicleIds = [...new Set(cartItems.map((item) => item.selectedVehicleId).filter((id): id is string => typeof id === 'string'))];
      if (selectedVehicleIds.length) {
        const vehicles = await prisma.vehicle.findMany({ where: { id: { in: selectedVehicleIds } }, select: { id: true, type: true } });
        const vehicleTypes = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle.type]));
        for (const item of cartItems) {
          const action = actionMap.get(item.actionId);
          if (action && item.selectedVehicleId) {
            actionMap.set(item.actionId, quotePublicTransit(action, vehicleTypes.get(item.selectedVehicleId)));
          }
        }
      }
      const educationItems = cartItems.filter((item) => EDUCATION_CHECKOUT.includes(actionMap.get(item.actionId)?.name ?? ''));
      const educationAction = actionMap.get(educationItems[0]?.actionId ?? '')?.name;
      const scholarshipRecords = (activeEducation?.scholarships as { year: number; amount: number }[] | null) ?? [];
      let scholarshipAmount: number | undefined;
      let childcarePlan: string | undefined;
      let continuingEducation: { id: string; blocks: number } | undefined;
      let petToAdopt: { size: PetSize; deathAgeMin: number; deathAgeMax: number } | undefined;
      let petToRelease: string | undefined;
      let educationChange: ReturnType<typeof prepareEducationChange> | undefined;
      const schedulesDivorce = dbActions.some((a) => a.name === DIVORCE_ACTION);
      const divorceItem = cartItems.find((item) => actionMap.get(item.actionId)?.name === DIVORCE_ACTION);

      const historyRecords = await prisma.actionHistory.findMany({
        where: { playerId: player.id, year: currentYear, actionId: { in: actionIds } },
      });
      const historyMap = new Map(
        (historyRecords as unknown as ActionHistoryRecord[]).map((h) => [h.actionId, h]),
      );
      const requiredActions = computeRequiredActions(player, currentYear);
      const upgradeNames = new Set([...requiredActions, ...getBirthUpgradeAdvice(player, currentYear)].map((action) => action.actionName));

      const validationErrors: string[] = [];
      if (cartItems.filter((item) => actionMap.get(item.actionId)?.name === TRY_FOR_CHILD_ACTION).length > 1) {
        validationErrors.push('Try for a child one attempt at a time. You can try again if the attempt is unsuccessful.');
      }
      if (educationItems.length > 1 || (educationItems.length && cartItems.length !== 1)) {
        validationErrors.push('Check out education changes separately.');
      } else if (educationAction === 'Pursue Education' || educationAction === 'Change Major') {
        const item = educationItems[0];
        const program = item.educationProgramId ? await prisma.educationProgram.findUnique({ where: { id: item.educationProgramId } }) : null;
        if (!program) validationErrors.push('Select an education program.');
        else {
          educationChange = prepareEducationChange(player, program as unknown as EduProgramRow, actionMap.get(item.actionId)?.name === 'Change Major', item.educationPartTime);
          if (educationChange.error) validationErrors.push(educationChange.error);
        }
      } else if (educationAction) {
        if (!activeEducation) validationErrors.push('You are not currently enrolled in a program.');
        else if (educationAction === 'Change School Full-Time/Part-Time' && !activeEducation.isPartTime && !activeEducation.program.partTimeAllowed) {
          validationErrors.push('This program does not offer part-time enrollment.');
        } else if (educationAction === 'Apply for Scholarships') {
          if (scholarshipRecords.some((award) => award.year === currentYear)) validationErrors.push('You have already applied for scholarships this year.');
          else scholarshipAmount = checkScholarshipEligibility(eligPlayer.skills, eligPlayer.traits);
        }
      }
      if (schedulesDivorce && divorce.reason) validationErrors.push(divorce.reason);
      let totalTimeBlocks = 0;
      let totalPtoBlocks = 0;
      let totalUnpaid = 0;
      let totalBreak = 0;
      let totalCost = 0;
      let reservedRoleBlocks = 0;
      let mentalHealthUnpaid = 0;

      // Check requested repetitions together with the current year's history.
      const perActionCount = new Map<string, number>();
      for (const item of cartItems) {
        perActionCount.set(item.actionId, (perActionCount.get(item.actionId) ?? 0) + 1);
      }
      for (const [aid, n] of perActionCount) {
        const action = actionMap.get(aid);
        if (action?.name === STAY_UP_LATE && n > timeBudget.breakdown.sleep) validationErrors.push('You have no more sleep blocks to trade.');
        const needsUpgrade = action && isAcquisitionAction(action.name) && upgradeNames.has(action.name);
        const freqError = action && checkFrequencyLimit(action, needsUpgrade ? null : historyMap.get(aid) ?? null, n);
        if (freqError) validationErrors.push(freqError);
        if (n > 1 && action && ['Install a Pool', 'Install Solar Panels'].includes(action.name)) validationErrors.push(`${action.name}: only one installation is allowed.`);
      }
      const checkoutNames = cartItems.map(({ actionId }) => actionMap.get(actionId)?.name);
      const doesInternship = checkoutNames.includes(INTERNSHIP_ACTION);
      if (doesInternship && !player.didInternshipThisYear) availableTimeBlocks += Math.min(timeBudget.breakdown.work, internshipWorkBlocks(player.employments));
      const lateNights = checkoutNames.filter((name) => name === STAY_UP_LATE).length;
      availableTimeBlocks += Math.min(timeBudget.breakdown.sleep, lateNights);
      if (checkoutNames.filter((name) => name === 'Self-Publish Book' || name === 'Submit Book to Publisher').length > 1) {
        validationErrors.push('Check out only one publication attempt per manuscript.');
      }
      if (checkoutNames.includes(GET_HOUSING_ACTION) && checkoutNames.some((name) => name === 'Remodel Home' || name === 'Install a Pool' || name === 'Install Solar Panels')) {
        validationErrors.push('Check out your move before improving your home.');
      }

      // Total PTO available across all active employments
      const totalPtoAvailable = timeBudget.ptoBlocks;

      for (const item of cartItems) {
        const action = actionMap.get(item.actionId);
        if (!action) {
          validationErrors.push(`Action ${item.actionId} not found`);
          continue;
        }
        if ((checkoutKind === 'cart' && action.executionType === 'express') || (checkoutKind === 'express' && action.executionType === 'cart')) {
          validationErrors.push(`${action.name} is not available with this checkout method.`);
        }

        const eligResult = checkCheckoutEligibility(action, player, eligPlayer);
        if (!eligResult.eligible) {
          validationErrors.push(`${action.name}: ${eligResult.reasons.join('; ')}`);
        }

        const userInput = action.userInput as { options?: Array<{ value: string }> } | null;
        if (action.name === 'Do Continuing Education') {
          const option = getSelectedOption(action, item.selectedOption);
          const formerJob = player.employments.filter((entry) => entry.jobId === item.selectedOption && entry.endAge !== null)
            .sort((a, b) => b.endAge! - a.endAge!)[0];
          if (cartItems.length !== 1 || !option?.timeBlocks || !formerJob) validationErrors.push('Select a former job and check out separately.');
          else continuingEducation = { id: formerJob.id, blocks: option.timeBlocks };
        }
        const improvementError = validateActionPurchase(action, item.selectedOption, player);
        if (improvementError) validationErrors.push(improvementError);
        if (action.name === 'Get Childcare') {
          if (cartItems.length !== 1 || !item.selectedOption || !CHILDCARE_PLANS.includes(item.selectedOption) || !player.children.some((c) => c.age < 13)) {
            validationErrors.push('Select a childcare plan for an eligible child and check out separately.');
          } else childcarePlan = item.selectedOption;
        }
        if (action.name === 'Adopt a Pet') {
          const size = item.selectedOption;
          const home = player.housingOwnerships.find((ownership) => ownership.endAge === null);
          if (cartItems.length !== 1 || (size !== 'small' && size !== 'large') || !home) {
            validationErrors.push('Select a pet size and check out separately. You must have housing.');
          } else {
            const pets = player.pets.filter((pet) => pet.isAlive);
            const result = adoptPet({ size, playerMoney: player.money, housingLimits: home.housing,
              currentSmallPets: pets.filter((pet) => pet.type === 'small').length,
              currentLargePets: pets.filter((pet) => pet.type === 'large').length });
            if (!result.canAdopt) validationErrors.push(result.reason ?? 'You cannot adopt this pet.');
            else petToAdopt = { size, deathAgeMin: result.deathAgeMin, deathAgeMax: result.deathAgeMax };
          }
        }
        if (action.name === 'Put Pet Up for Adoption') {
          const pet = player.pets.find((pet) => pet.id === item.selectedOption && pet.isAlive);
          if (cartItems.length !== 1 || !pet) validationErrors.push('Select one of your living pets and check out separately.');
          else petToRelease = pet.id;
        }
        if (action.name === 'Find a Job') validationErrors.push('Choose and apply for a job from the Jobs page.');
        if (action.name === 'Find Love') validationErrors.push('Open the dating action to choose a match or pass.');
        if (action.name === 'Apply to Adopt Child') validationErrors.push('Submit an adoption application through the family action.');
        if (userInput?.options?.length && !getSelectedOption(action, item.selectedOption)) {
          validationErrors.push(`${action.name}: a plan must be selected`);
        }

        const split = resolveCartItemBlocks(action, item);
        const success = resolveActionEffects(action, item.selectedOption).success as { timeBlocks?: number } | undefined;
        reservedRoleBlocks += Math.max(0, (success?.timeBlocks ?? 0) - totalBlocks(split));
        const totalItemBlocks = totalBlocks(split);

        validationErrors.push(...validateItemBlocks(action, eligPlayer, split, item.selectedOption));

        totalTimeBlocks += split.activityBlocks;
        totalPtoBlocks += split.ptoBlocks;
        totalUnpaid += split.unpaidBlocks;
        if (action.name === MENTAL_HEALTH_DAY) mentalHealthUnpaid += split.unpaidBlocks;
        totalBreak += split.schoolBreakBlocks;
        totalCost += resolveCartItemCost(action, item, {
          timeBlocks: totalItemBlocks,
          familySize,
          ...getSeniorPricing(player),
          playerAge: player.age,
          playerJobTitles: jobTitles,
          hasInsurance: player.hasHealthInsurance,
          hasBike,
          ...homeValueContext,
        });
      }

      // Reserve time blocks for required actions not being done in this checkout.
      const cartActionNames = new Set(
        cartItems.map((c) => actionMap.get(c.actionId)?.name).filter(Boolean) as string[],
      );
      const unmetRequired = requiredActions.filter((r) => !cartActionNames.has(r.actionName));
      const reservedBlocks = unmetRequired.reduce((s, r) => s + r.blocks, 0);
      if (reservedRoleBlocks && (totalTimeBlocks + reservedRoleBlocks > availableTimeBlocks ||
        totalTimeBlocks + totalBreak + reservedBlocks + reservedRoleBlocks > availableTimeBlocks + timeBudget.schoolBreakBlocks)) {
        validationErrors.push(`Keep ${reservedRoleBlocks} extra activity blocks available in case you land the role.`);
      }

      if (totalUnpaid > timeBudget.unpaidBlocks) validationErrors.push('Not enough unpaid leave for this checkout.');
      if (mentalHealthUnpaid > timeBudget.mentalHealthLeaveBlocks) validationErrors.push('Not enough scheduled work leave for your mental health day.');
      if (totalBreak > timeBudget.schoolBreakBlocks) validationErrors.push('Not enough School Break blocks for this checkout.');
      if (totalTimeBlocks > availableTimeBlocks || totalTimeBlocks + totalBreak + reservedBlocks > availableTimeBlocks + timeBudget.schoolBreakBlocks) {
        validationErrors.push(
          reservedBlocks > 0
            ? `${reservedBlocks} time block${reservedBlocks === 1 ? ' is' : 's are'} set aside for a required action (${unmetRequired
                .map((r) => r.actionName)
                .join(', ')}). Remove something or add that action to your plan.`
            : `This cart uses ${totalTimeBlocks} time blocks, but you only have ${availableTimeBlocks} available. Reduce or remove an item to continue.`,
        );
      }
      if (totalPtoBlocks > totalPtoAvailable) {
        validationErrors.push(
          `This cart uses ${totalPtoBlocks} PTO blocks, but you only have ${totalPtoAvailable} available. Reduce or remove an item to continue.`,
        );
      }
      if (totalCost > availableMoney) {
        validationErrors.push(
          `This cart costs ${formatMoney(totalCost)}, but you only have ${formatMoney(availableMoney)}. Reduce or remove an item to continue.`,
        );
      }

      // ── "Get Housing" / "Get Transportation" — resolve the player's choice ──
      const housingResolved = new Map<string, Extract<ResolveHousingResult, { housing: HousingRow }>>();
      const vehicleResolved = new Map<string, Extract<ResolveVehicleResult, { vehicle: VehicleRow }>>();
      {
        const cheapestRentAnnual = await getCheapestRentAnnual();
        const couchYears = (player as unknown as { couchSurfYearsUsed?: number }).couchSurfYearsUsed ?? 0;
        for (const item of cartItems) {
          const action = actionMap.get(item.actionId);
          if (!action) continue;
          if (action.name === GET_HOUSING_ACTION) {
            const housing = item.selectedHousingId
              ? ((await prisma.housing.findUnique({ where: { id: item.selectedHousingId } })) as unknown as HousingRow | null)
              : null;
            const r = resolveGetHousing({
              housing,
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              player: { ...(player as any), couchSurfYearsUsed: couchYears },
              cheapestRentAnnual,
              projectedIncome: player.projectedIncome,
              requestedLocation: item.housingLocation,
              inflationRates: (session.inflationRates as unknown as InflationRates[]) ?? [],
              currentYear,
            });
            if ('error' in r) validationErrors.push(r.error);
            else housingResolved.set(item.actionId, r);
          } else if (action.name === GET_TRANSPORT_ACTION) {
            const vehicle = item.selectedVehicleId
              ? ((await prisma.vehicle.findUnique({ where: { id: item.selectedVehicleId } })) as unknown as VehicleRow | null)
              : null;
            const r = resolveGetTransportation({
              vehicle,
              player: {
                age: player.age,
                location: player.location,
                maritalStatus: player.maritalStatus,
                children: player.children.map((c) => ({ age: c.age })),
                spouse: player.spouse,
                employments: player.employments.map((e) => ({
                  isActive: e.isActive,
                  job: { title: e.job.title, benefits: e.job.benefits },
                })),
                money: player.money,
                vehicleOwnerships: player.vehicleOwnerships.map((o) => ({
                  id: o.id,
                  endAge: o.endAge,
                  isSpouseVehicle: o.isSpouseVehicle,
                })),
              },
            });
            if ('error' in r) validationErrors.push(r.error);
            else vehicleResolved.set(item.actionId, r);
          }
        }

        if ([...housingResolved.values()].some((r) => r.housing.type === 'couch') &&
            totalTimeBlocks + totalBreak + reservedBlocks + COUCH_MOVING_BLOCKS > availableTimeBlocks + timeBudget.schoolBreakBlocks) {
          validationErrors.push('Moving onto a friend’s couch takes one additional activity block. Leave room for it before checking out.');
        }

        // Combined up-front cost: action costs + home purchase + vehicle purchase,
        // minus proceeds from selling the player's current owned home.
        const housingUpFront = [...housingResolved.values()].reduce(
          (s, r) => s + r.purchasePrice - r.saleProceeds,
          0,
        );
        const vehiclePurchase = [...vehicleResolved.values()].reduce((s, r) => s + r.purchasePrice, 0);
        const extraUpFront = Math.max(0, housingUpFront) + vehiclePurchase;
        if (extraUpFront > 0 && totalCost + extraUpFront > availableMoney) {
          validationErrors.push(
            `Your plan needs ${formatMoney(totalCost + extraUpFront)} up front (including the home / vehicle purchase). You have ${formatMoney(availableMoney)} — take a loan on the Finances page first.`,
          );
        }
      }

      if (validationErrors.length > 0) {
        res.status(400).json({ errors: validationErrors });
        return;
      }

      // ── Apply effects ─────────────────────────────────────────────────────

      let totalLemonsEarned = 0;
      let incomeEarned = 0;
      let goodDeedsCompleted = 0;
      const lemonsByItem: number[] = [];
      const taxableIncomeByItem: number[] = [];
      let healthDeltaTemp = 0;
      let healthDeltaPerm = 0;
      let stressDelta = [...housingResolved.values()].some((r) => r.housing.type === 'couch') ? COUCH_STRESS : 0;
      const triedForChild = dbActions.some((action) => action.name === TRY_FOR_CHILD_ACTION);
      const expectedBabies = triedForChild ? rollConception(player.age) : 0;
      if (triedForChild && !expectedBabies) stressDelta += 2;
      const skillGains: Record<string, number> = {};
      const traitGains: Record<string, number> = {};
      
      // Career progress tracking
      let newWritingProgress: WritingProgress | null = player.writingProgress as WritingProgress | null;
      let newMusicProgress: MusicProgress | null = player.musicProgress as MusicProgress | null;
      let newActingProgress: ActingProgress | null = player.actingProgress as ActingProgress | null;
      
      // Home improvements tracking
      const activeHousing = player.housingOwnerships.find((h) => h.endAge === null);
      const newImprovements: HomeImprovement[] = [];

      // Compute all deltas before the transaction
      const roleBlocksByItem: number[] = [];
      const deedActions = new Set<string>();
      const grandkidActions = await prisma.action.findMany({
        where: { name: { in: GRANDKID_ACTIONS } }, select: { id: true },
      });
      const grandkidHistory = grandkidActions.length ? await prisma.actionHistory.findMany({
        where: { playerId: player.id, year: currentYear, actionId: { in: grandkidActions.map(({ id }) => id) } },
        select: { totalTimeBlocks: true },
      }) : [];
      let grandkidHealthRemaining = Math.max(0, GRANDKID_HEALTH_CAP -
        grandkidHistory.reduce((sum, row) => sum + row.totalTimeBlocks, 0));
      for (const item of cartItems) {
        const action = actionMap.get(item.actionId)!;
        const split = resolveCartItemBlocks(action, item);
        const auditionBlocks = totalBlocks(split);
        
        // Handle conditional actions (actor auditions with success/failure)
        const baseEffects = resolveActionEffects(action, item.selectedOption);
        const hasConditionalLogic = baseEffects.success || baseEffects.failure;
        
        let itemEffects = baseEffects;
        let actionSucceeded = true;
        
        if (hasConditionalLogic) {
          const auditionEffects = action.name === 'Audition for Commercials' && !baseEffects.successChance
            ? { ...baseEffects, successChance: { inputs: [], tiers: [{ chance: calculateAuditionSuccessChance(
              eligPlayer.traits.bravery ?? 0, eligPlayer.traits.charisma ?? 0, eligPlayer.traits.creativity ?? 0,
              newActingProgress?.hasAgent ?? false,
            ) }] } } : baseEffects;
          const [success, conditionalEffects] = rollConditionalAction(
            { ...action, effects: auditionEffects },
            eligPlayer.skills,
            eligPlayer.traits,
          );
          actionSucceeded = success;
          itemEffects = conditionalEffects;
        }
        const roleBlocks = hasConditionalLogic && typeof itemEffects.timeBlocks === 'number'
          ? Math.max(0, itemEffects.timeBlocks - auditionBlocks) : 0;
        roleBlocksByItem.push(roleBlocks);
        totalTimeBlocks += roleBlocks;
        const tb = auditionBlocks + roleBlocks;
        
        const criteria = itemEffects.publishCriteria as { writing: number; creativity: number } | undefined;
        const publisherAccepted = action.name === 'Submit Book to Publisher' && !!criteria &&
          (eligPlayer.skills.writing ?? 0) > criteria.writing && (eligPlayer.traits.creativity ?? 0) > criteria.creativity;
        const pay = action.name === 'Submit Book to Publisher' && !publisherAccepted
          ? { flat: 0, perBlock: 0 }
          : actionPay(itemEffects, eligPlayer.skills, eligPlayer.traits, jobTitles);
        incomeEarned += pay.flat + pay.perBlock * tb;
        taxableIncomeByItem.push(TAXABLE_INCOME_ACTIONS.has(action.name) ? pay.flat + pay.perBlock * tb : 0);

        const reward = actionDeedReward(calculateLemonsEarned(action, tb, itemEffects), itemEffects,
          player.goodDeedCount + goodDeedsCompleted);
        totalLemonsEarned += reward.lemons;
        goodDeedsCompleted += reward.goodDeeds;
        if (reward.goodDeeds && (reward.lemons > 0 || tb > 0)) deedActions.add(action.name);
        lemonsByItem.push(reward.lemons);
        let { temporary, permanent } = calculateHealthDelta(action, tb, itemEffects);
        if (temporary > 0 && GRANDKID_ACTIONS.includes(action.name)) {
          const capped = Math.min(temporary, grandkidHealthRemaining);
          grandkidHealthRemaining -= capped;
          temporary = capped;
        }
        healthDeltaTemp += temporary;
        healthDeltaPerm += permanent;
        stressDelta += calculateStressDelta(action, tb, itemEffects, split.ptoBlocks + split.unpaidBlocks);

        if (action.name === 'Teach Summer Courses') {
          const teachingStress = jobTitles.includes('Professor') ? itemEffects.professorStress : itemEffects.teacherStress;
          if (typeof teachingStress === 'number') stressDelta += teachingStress;
        }
        const { skills, traits } = calculateAttributeGains(action, tb, itemEffects, player.children);
        for (const [k, v] of Object.entries(skills)) skillGains[k] = (skillGains[k] ?? 0) + v;
        for (const [k, v] of Object.entries(traits)) traitGains[k] = (traitGains[k] ?? 0) + v;
        
        // Track career progress
        if (action.name === 'Write a Book') {
          newWritingProgress = addWritingTimeBlocks(newWritingProgress, tb);
        } else if (action.name === 'Self-Publish Book') {
          newWritingProgress = publishBook(newWritingProgress, currentYear, pay.flat);
        } else if (action.name === 'Submit Book to Publisher') {
          if (publisherAccepted) {
            newWritingProgress = publishBook(newWritingProgress, currentYear, pay.flat);
          }
          // If rejected, no book is published (player can try again or self-publish)
        } else if (action.name === 'Release EP') {
          newMusicProgress = addMusicRelease(newMusicProgress, 'EP', currentYear, pay.flat);
        } else if (action.name === 'Release Album') {
          newMusicProgress = addMusicRelease(newMusicProgress, 'Album', currentYear, pay.flat);
        } else if (['Audition for Commercials', 'Audition for Movies', 'Audition for TV Shows'].includes(action.name)) {
          const roleType = action.name === 'Audition for Commercials' ? 'Commercial' 
            : action.name === 'Audition for Movies' ? 'Movie' 
            : 'TV Show';
          newActingProgress = addActingRole(newActingProgress, roleType, currentYear, pay.flat, actionSucceeded);
        }
        
        // Track home improvements
        if (activeHousing && ['Install a Pool', 'Install Solar Panels', 'Remodel Home'].includes(action.name)) {
          const cost = resolveCartItemCost(action, item, {
            timeBlocks: tb,
            familySize,
            ...getSeniorPricing(player),
            playerAge: player.age,
            playerJobTitles: jobTitles,
            hasInsurance: player.hasHealthInsurance,
            hasBike,
            ...homeValueContext,
          });
          const type = action.name === 'Install a Pool' ? 'pool' : action.name === 'Install Solar Panels' ? 'solar_panels' : 'remodel';
          const pool = calculatePoolCost(activeHousing.purchasePrice ?? 0, activeHousing.yearsLived);
          const valueIncrease = type === 'pool' ? pool.valueIncrease : type === 'solar_panels' ? SOLAR_PANELS_VALUE_INCREASE : calculateRemodelValueIncrease(cost);
          newImprovements.push({ type, cost, valueIncrease, appliedAge: player.age,
            ...(type === 'pool' ? { annualMaintenanceCost: Number(itemEffects.annualMaintenance ?? pool.annualMaintenance) } : {}) });
        }
      }

      // Compute new health values
      const ep = asExtended(player);
      const chronicCount = (ep.chronicConditions as string[]).length;
      let newHealth = ep.health;
      let newMaxHealth = ep.maxHealth;
      let newTempDebt = ep.temporaryHealthDebt;

      if (healthDeltaTemp > 0) {
        const gain = chronicCount > 0 ? Math.ceil(healthDeltaTemp * 0.8) : healthDeltaTemp;
        newHealth = Math.min(newHealth + gain, newMaxHealth);
      } else if (healthDeltaTemp < 0) {
        const actualLoss = Math.min(-healthDeltaTemp, newHealth);
        newHealth = Math.max(0, newHealth + healthDeltaTemp);
        newTempDebt += actualLoss;
      }

      if (healthDeltaPerm > 0) {
        newMaxHealth = Math.min(100, newMaxHealth + healthDeltaPerm);
        const gain = chronicCount > 0 ? Math.ceil(healthDeltaPerm * 0.8) : healthDeltaPerm;
        newHealth = Math.min(newHealth + gain, newMaxHealth);
      } else if (healthDeltaPerm < 0) {
        newMaxHealth = Math.max(0, newMaxHealth + healthDeltaPerm);
        newHealth = Math.max(0, Math.min(newHealth + healthDeltaPerm, newMaxHealth));
      }

      // Compute new skills/traits
      const currentSkills = player.skills as Record<string, number>;
      const currentTraits = player.traits as Record<string, number>;
      const newSkills = { ...currentSkills };
      const newTraits = { ...currentTraits };
      for (const [k, v] of Object.entries(skillGains)) {
        newSkills[k] = Math.min(100, Math.max(0, (newSkills[k] ?? 0) + v));
      }
      for (const [k, v] of Object.entries(traitGains)) {
        newTraits[k] = Math.min(100, Math.max(0, (newTraits[k] ?? 0) + v));
      }

      const newStress = Math.min(100, Math.max(0, ep.stress + stressDelta));

      // Grant CPR certification if "Get CPR Certification" action is in the cart (Req 43.5)
      let newCertifications: unknown = player.certifications;
      const hasCprAction = cartItems.some((item) => {
        const action = actionMap.get(item.actionId);
        return action?.name === 'Get CPR Certification';
      });
      if (hasCprAction) {
        newCertifications = grantCertification(
          { certifications: player.certifications },
          'cpr',
          currentYear,
        );
      }

      const deedEvents = await prisma.$transaction(async (tx) => {
        // Lock and compare the player snapshot before committing the checkout.
        // Concurrent checkouts must not both spend the same time or balance.
        const claimed = await tx.player.updateMany({
          where: { id: player.id, updatedAt: player.updatedAt, yearComplete: false },
          data: { updatedAt: new Date(Math.max(Date.now(), player.updatedAt.getTime() + 1)) },
        });
        if (claimed.count !== 1) throw new CheckoutConflict();
        if (educationChange?.apply) await educationChange.apply(tx);
        if (continuingEducation) await tx.employment.update({ where: { id: continuingEducation.id },
          data: { continuingEducationBlocks: { increment: continuingEducation.blocks } } });
        if (petToAdopt) {
          const { size, deathAgeMin, deathAgeMax } = petToAdopt;
          await tx.pet.create({ data: { playerId: player.id, type: size, age: 0, isAlive: true, deathAgeMin, deathAgeMax } });
        }
        if (petToRelease) {
          const released = await tx.pet.updateMany({ where: { id: petToRelease, playerId: player.id, isAlive: true }, data: { isAlive: false } });
          if (!released.count) throw new CheckoutConflict();
        }
        if (activeEducation && educationAction === 'Drop Out of School') {
          await tx.education.update({ where: { id: activeEducation.id }, data: { isActive: false, scholarships: [] } });
        } else if (activeEducation && educationAction === 'Change School Full-Time/Part-Time') {
          await tx.education.update({ where: { id: activeEducation.id }, data: { isPartTime: !activeEducation.isPartTime } });
        } else if (activeEducation && scholarshipAmount !== undefined) {
          await tx.education.update({ where: { id: activeEducation.id }, data: { scholarships: [...scholarshipRecords, { year: currentYear, amount: scholarshipAmount }] } });
        }
        // Upsert action history for each cart item
        for (const [index, item] of cartItems.entries()) {
          const action = actionMap.get(item.actionId)!;
          const split = resolveCartItemBlocks(action, item);
          split.activityBlocks += roleBlocksByItem[index];
          const tb = totalBlocks(split);
          const cost = resolveCartItemCost(action, item, {
            timeBlocks: tb,
            familySize,
            ...getSeniorPricing(player),
            playerAge: player.age,
            playerJobTitles: jobTitles,
            hasInsurance: player.hasHealthInsurance,
            hasBike,
            ...homeValueContext,
          });
          const lemons = lemonsByItem[index];
          const taxableIncome = taxableIncomeByItem[index];
          const familyTimeBlocks = actionTimeBucket(action, familySize).category === 'family' &&
            actionTimeBucket(action).category !== 'family' ? tb : 0;

          await tx.actionHistory.upsert({
            where: {
              playerId_actionId_year: {
                playerId: player.id,
                actionId: action.id,
                year: currentYear,
              },
            },
            create: {
              playerId: player.id,
              actionId: action.id,
              year: currentYear,
              count: 1,
              totalCost: cost,
              totalTimeBlocks: tb,
              familyTimeBlocks,
              ...split,
              lemonsEarned: lemons,
              taxableIncome,
            },
            update: {
              count: { increment: 1 },
              totalCost: { increment: cost },
              totalTimeBlocks: { increment: tb },
              familyTimeBlocks: { increment: familyTimeBlocks },
              activityBlocks: { increment: split.activityBlocks },
              ptoBlocks: { increment: split.ptoBlocks },
              unpaidBlocks: { increment: split.unpaidBlocks },
              schoolBreakBlocks: { increment: split.schoolBreakBlocks },
              lemonsEarned: { increment: lemons },
              taxableIncome: { increment: taxableIncome },
            },
          });
        }

        // ── Acquire housing / vehicles for "Get Housing" / "Get Transportation" ──
        // Stress from these is already in the action effects, so applyMoveStress
        // / applyChangeStress are false here.
        for (const [, r] of housingResolved) {
          await acquireHousing(tx, {
            player,
            housing: r.housing,
            housingId: r.housing.id,
            resolvedLocation: r.resolvedLocation,
            currentOwnership: r.currentOwnership,
            inflationRates: (session.inflationRates as unknown as InflationRates[]) ?? [],
            currentYear,
            applyMoveStress: false,
          });
        }
        for (const [, r] of vehicleResolved) {
          await acquireVehicle(tx, {
            player: { id: player.id, age: player.age },
            vehicleId: r.vehicle.id,
            vehicleType: r.vehicle.type,
            purchasePrice: r.purchasePrice,
            forSpouse: false,
            currentOwnershipId: r.currentOwnershipId,
            applyChangeStress: false,
          });
        }

        // Deduct PTO from employments (distribute across active employments in order)
        if (totalPtoBlocks > 0) {
          let ptoToDeduct = totalPtoBlocks;
          const activeEmployments = player.employments.filter((e) => e.isActive && e.ptoRemaining > 0);
          for (const emp of activeEmployments) {
            if (ptoToDeduct <= 0) break;
            const deduct = Math.min(ptoToDeduct, emp.ptoRemaining);
            await tx.employment.update({
              where: { id: emp.id },
              data: {
                ptoRemaining: { decrement: deduct },
                ptoUsed: { increment: deduct },
              },
            });
            ptoToDeduct -= deduct;
          }
        }

        let unpaidRemaining = totalUnpaid;
        let payReduction = 0;
        for (const emp of player.employments.filter((job) => job.isActive && !job.isSeasonal)
          .sort((a, b) => Number(canTakeMentalHealthLeave(b)) - Number(canTakeMentalHealthLeave(a)) || a.id.localeCompare(b.id))) {
          const used = Math.min(unpaidRemaining, emp.unpaidTimeOffRemaining);
          if (!used) continue;
          const updated = await tx.employment.updateMany({
            where: { id: emp.id, isActive: true, unpaidTimeOffRemaining: { gte: used } },
            data: { unpaidTimeOffRemaining: { decrement: used } },
          });
          if (updated.count !== 1) throw new CheckoutConflict();
          payReduction += unpaidLeavePay(emp.currentSalary, emp.job.timeBlocks, emp.isPartTime, used);
          unpaidRemaining -= used;
        }

        // Update player state
        await tx.player.update({
          where: { id: player.id },
          data: {
            money: { increment: incomeEarned - totalCost },
            unpaidLeavePayReduction: { increment: payReduction },
            ...(doesInternship ? { didInternshipThisYear: true } : {}),
            ...(childcarePlan !== undefined ? { childcarePlan } : {}),
            ...(expectedBabies ? { expectedBabies, birthDueYear: currentYear + 1 } : {}),
            ...(schedulesDivorce && !divorce.reason ? {
              divorceEffectiveYear: divorce.effectiveYear,
              divorceKeepSpouseVehicle: divorce.canChooseVehicle && divorceItem?.selectedOption === 'keep_spouse',
            } : {}),
            health: newHealth,
            maxHealth: newMaxHealth,
            ...(({ temporaryHealthDebt: newTempDebt }) as Record<string, unknown>),
            stress: newStress,
            totalLemonsEarned: { increment: totalLemonsEarned },
            goodDeedCount: { increment: goodDeedsCompleted },
            skills: newSkills,
            traits: newTraits,
            certifications: newCertifications as Prisma.InputJsonValue,
            ...(newWritingProgress ? { writingProgress: { ...newWritingProgress, books: newWritingProgress.books.map((book) => ({ ...book })) } } : {}),
            ...(newMusicProgress ? { musicProgress: { ...newMusicProgress, releases: newMusicProgress.releases.map((release) => ({ ...release })) } } : {}),
            ...(newActingProgress ? { actingProgress: { ...newActingProgress, roles: newActingProgress.roles.map((role) => ({ ...role })) } } : {}),
          } as Parameters<typeof tx.player.update>[0]['data'],
        });

        // Update session pitcher
        if (totalLemonsEarned > 0) {
          await adjustPitcherLemons(tx, gameSessionId, player.id, totalLemonsEarned);
        }
        
        // Update home improvements if any were added
        if (activeHousing && newImprovements.length) {
          await tx.housingOwnership.update({
            where: { id: activeHousing.id },
            data: { improvements: [...(Array.isArray(activeHousing.improvements) ? activeHousing.improvements : []), ...newImprovements.map((improvement) => ({ ...improvement }))] },
          });
        }
        const events = [];
        for (const name of [...deedActions].sort()) events.push(await createActionDeedOpportunity(tx, player.id, currentYear, name));
        return events;
      });

      // ── Broadcast WebSocket events ────────────────────────────────────────

      const io = getIO();
      for (const event of deedEvents) io.to(`game:${gameSessionId}`).except(`player:${player.id}`).emit('goodDeedOpportunity', {
        fromPlayerId: player.id, cardEventId: event.id,
      });
      if (triedForChild) {
        await notifyConceptionResult(player.id, (['not_pregnant', 'single', 'twins', 'triplets'] as const)[expectedBabies], io);
      }

      const updatedPitcher = totalLemonsEarned > 0
        ? await prisma.gameSession.findUnique({
          where: { id: gameSessionId },
          select: { pitcherCurrentLemons: true, pitcherYearlyGoal: true },
        }) : null;
      if (updatedPitcher) {
        io.to(`game:${gameSessionId}`).emit('lemonAdded', {
          playerId: player.id,
          lemonsAdded: totalLemonsEarned,
          totalLemons: updatedPitcher.pitcherCurrentLemons,
          pitcherGoal: updatedPitcher.pitcherYearlyGoal,
        });
      }

      const updatedPlayer = await prisma.player.findUnique({
        where: { id: player.id },
        select: {
          money: true,
          health: true,
          maxHealth: true,
          stress: true,
          age: true,
          isAlive: true,
          isRetired: true,
          yearComplete: true,
          totalLemonsEarned: true,
        },
      });

      io.to(`game:${gameSessionId}`).emit('playerStateChanged', {
        playerId: player.id,
        changes: updatedPlayer ?? {},
      });

      res.json({
        success: true,
        ...(triedForChild ? { expectedBabies } : {}),
        ...(scholarshipAmount === undefined ? {} : { message: scholarshipAmount > 0
          ? `You received a $${scholarshipAmount.toLocaleString()} scholarship. It will apply toward your tuition.`
          : 'You did not receive a scholarship this year.' }),
        lemonsEarned: totalLemonsEarned,
        pitcherLemons: updatedPitcher?.pitcherCurrentLemons,
        pitcherGoal: updatedPitcher?.pitcherYearlyGoal,
         healthChange: { temporary: newHealth - player.health - (newMaxHealth - player.maxHealth), permanent: newMaxHealth - player.maxHealth },
         newHealth,
         stressChange: newStress - player.stress,
         newStress,
        skillGains,
        traitGains,
        totalCost,
        totalTimeBlocks,
        incomeEarned,
        newMoney: updatedPlayer?.money,
        ...(schedulesDivorce && !divorce.reason ? { divorceScheduled: divorce } : {}),
        ...(educationChange && !educationChange.error ? { educationProgramName: educationChange.programName } : {}),
      });
    } catch (err) {
      if (err instanceof CheckoutConflict) {
        res.status(409).json({ error: 'Your game state changed. Refresh and try checkout again.' });
        return;
      }
      console.error('[actions/execute]', err);
      res.status(500).json({ error: 'Internal server error' });
    }
}

router.post('/execute', authorize, validatePlayerAlive, executeActions);

class CheckoutConflict extends Error {}

export default router;
