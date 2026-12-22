/**
 * Action System — Eligibility Checker and Cost Calculator
 *
 * Pure helper functions used by the actions route.
 * Requirements: Req 8, Req 22, Req 34
 */

import { canTakeMentalHealthLeave, MENTAL_HEALTH_DAY } from './actionTime';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ActionRequirements {
  eligibleProgramNames?: string[];
  skills?: Record<string, number>;
  traits?: Record<string, number>;
  health?: number;
  certifications?: string[];
  minAge?: number;
  maxAge?: number;
  enrolled?: boolean;
  eligibleProgramTypes?: string[];
  eligibleHousingNames?: string[];
  hasPool?: boolean;
  hasSolarPanels?: boolean;
  location?: string;
  other?: string[];
  // Special flags used by specific actions
  hasCPRCert?: boolean;
  hasGrandkids?: boolean;
  inSchool?: boolean;
  job?: string[];
  physicalAbility?: number;
  compassion?: number;
  caution?: number;
  goodWithKids?: number;
  patience?: number;
  stressTolerance?: number;
  minSkill?: number;
  hasPTOOrUnpaidTimeBlocks?: boolean;
  hasPTODaysAvailable?: boolean;
  minCarSeatsForFamily?: boolean;
  ptoOrUnpaidTimeBlocks?: number;
  retiredExempt?: boolean;
}

export interface ActionDiscounts {
  hasInsurance?: { cost: number };
  seniorCost?: number;
  freeForJobs?: string[];
  hasBike?: { cost: number };
  jobDiscounts?: Record<string, number>;
}

export interface ActionEffects {
  lemons?: number;
  lemonsPerBlock?: number;
  health?: number;
  healthPerBlock?: number;
  stress?: number;
  stressPerBlock?: number;
  stressPerPTOBlock?: number;
  [key: string]: unknown;
}

export interface ActionRow {
  id: string;
  name: string;
  category: unknown; // string[]
  description: string;
  requirements: unknown;
  cost: number;
  costFormula: string;
  baseCost: number | null;
  seniorDiscount: boolean;
  minTimeBlocks: number;
  maxTimeBlocks: number | null;
  timeBlockIncrement: number | null;
  requiresPTO: boolean;
  allowsPTO: boolean;
  userInput: unknown;
  effects: unknown;
  executionType: string;
  frequency: string;
  discounts: unknown;
}

export function actionPay(effects: Record<string, unknown>, skills: Record<string, number>, traits: Record<string, number>, jobs: string[]) {
  const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  const skill = Math.max(0, ...Object.values(skills));
  const tier = skill >= 51 ? 'skill51to100' : skill >= 31 ? 'skill31to50' : skill >= 11 ? 'skill11to30' : 'skill9to10';
  const rates = effects.incomePerBlock;
  const perBlock = rates && typeof rates === 'object' && skill >= 9 ? positive((rates as Record<string, unknown>)[tier]) : positive(rates);
  const flat = positive(effects.income) + (jobs.includes('Professor') ? positive(effects.professorIncome) : jobs.includes('Teacher') ? positive(effects.teacherIncome) : 0);
  
  // Handle salary formulas for career actions (musician, actor, author)
  const salaryFormula = effects.salaryFormula as Record<string, unknown> | undefined;
  if (salaryFormula) {
    const income = evaluateSalaryFormula(salaryFormula, skills, traits);
    return { flat: flat + income, perBlock };
  }
  
  return { flat, perBlock };
}

/**
 * Calculate success chance for conditional actions (e.g., actor auditions).
 * Returns a value between 0 and 1 representing probability of success.
 */
export function calculateSuccessChance(
  effects: Record<string, unknown>,
  skills: Record<string, number>,
  traits: Record<string, number>,
): number {
  const successChance = effects.successChance as Record<string, unknown> | undefined;
  if (!successChance) return 1; // No success chance defined = always succeeds

  const inputs = successChance.inputs as string[] | undefined;
  const tiers = successChance.tiers as Array<Record<string, unknown>> | undefined;

  if (!inputs || !tiers) return 1;

  // Calculate total score from skills and traits
  let totalScore = 0;
  for (const input of inputs) {
    totalScore += (skills[input] ?? 0) + (traits[input] ?? 0);
  }

  // Find matching tier and return chance
  for (const tier of tiers) {
    const min = typeof tier.min === 'number' ? tier.min : -Infinity;
    const max = typeof tier.max === 'number' ? tier.max : Infinity;

    if (totalScore >= min && totalScore <= max) {
      return typeof tier.chance === 'number' ? tier.chance : 0;
    }
  }

  return 0;
}

/**
 * Roll for success/failure on conditional actions and return the appropriate effects.
 * Returns [didSucceed, effectsToApply]
 */
export function rollConditionalAction(
  action: ActionRow,
  skills: Record<string, number>,
  traits: Record<string, number>,
): [boolean, Record<string, unknown>] {
  const effects = action.effects as Record<string, unknown>;
  const successChance = calculateSuccessChance(effects, skills, traits);

  // Roll for success
  const didSucceed = Math.random() < successChance;

  // Return appropriate effects
  if (didSucceed && effects.success) {
    return [true, effects.success as Record<string, unknown>];
  } else if (!didSucceed && effects.failure) {
    return [false, effects.failure as Record<string, unknown>];
  }

  // Fallback to base effects if no conditional effects defined
  return [didSucceed, effects];
}

/**
 * Evaluate complex salary formulas used by career actions.
 * Supports tier-based, skill-based, and uniform distribution formulas.
 */
function evaluateSalaryFormula(
  formula: Record<string, unknown>,
  skills: Record<string, number>,
  traits: Record<string, number> = {},
): number {
  // Uniform distribution (e.g., tours: random between min and max)
  if (typeof formula.incomeMin === 'number' && typeof formula.incomeMax === 'number' && formula.distribution === 'uniform') {
    return Math.floor(Math.random() * (formula.incomeMax - formula.incomeMin + 1)) + formula.incomeMin;
  }
  
  // Actor exponential formula with bounds
  if (formula.input === 'actingTraitsSum' && formula.lowerBound && formula.upperBound) {
    const actingScore = (traits.bravery ?? 0) + (traits.charisma ?? 0) + (traits.creativity ?? 0);
    const lowerBound = formula.lowerBound as { a: number; b: number };
    const upperBound = formula.upperBound as { a: number; b: number };
    
    const lowerIncome = lowerBound.a * Math.pow(lowerBound.b, actingScore);
    const upperIncome = upperBound.a * Math.pow(upperBound.b, actingScore);
    
    // Random between bounds
    const min = Math.floor(Math.min(lowerIncome, upperIncome));
    const max = Math.floor(Math.max(lowerIncome, upperIncome));
    return min + Math.floor(Math.random() * (max - min + 1));
  }
  
  // Tier-based formulas (e.g., Release EP/Album)
  const tiers = formula.tiers as Array<Record<string, unknown>> | undefined;
  if (tiers && Array.isArray(tiers)) {
    // Calculate total skill score from inputs
    const inputs = formula.inputs as string[] | undefined;
    let totalScore = 0;
    if (inputs && Array.isArray(inputs)) {
      for (const skillName of inputs) {
        totalScore += skills[skillName] ?? traits[skillName] ?? 0;
      }
    } else if (formula.input && typeof formula.input === 'string') {
      // Single skill input (e.g., charisma for opening tour)
      totalScore = skills[formula.input] ?? traits[formula.input] ?? 0;
    }
    
    // Find matching tier
    for (const tier of tiers) {
      const min = typeof tier.min === 'number' ? tier.min : -Infinity;
      const max = typeof tier.max === 'number' ? tier.max : Infinity;
      
      if (totalScore >= min && totalScore <= max) {
        // Simple tier with fixed income
        if (typeof tier.income === 'number') {
          return tier.income;
        }
        
        // Tier with income range and distribution
        const incomeMin = typeof tier.incomeMin === 'number' ? tier.incomeMin : 0;
        const incomeMax = typeof tier.incomeMax === 'number' ? tier.incomeMax : incomeMin;
        const distribution = tier.distribution as string | undefined;
        
        if (distribution === 'uniform' || distribution === 'normal') {
          // For normal distribution, we'll use a simple approximation
          return Math.floor(Math.random() * (incomeMax - incomeMin + 1)) + incomeMin;
        } else if (distribution === 'skewed_right') {
          // Skewed right: more likely to get lower values
          const random = Math.random() * Math.random(); // Square for skew
          return Math.floor(random * (incomeMax - incomeMin)) + incomeMin;
        } else if (distribution === 'skewed_left') {
          // Skewed left: more likely to get higher values
          const random = 1 - (Math.random() * Math.random()); // Inverse square for skew
          return Math.floor(random * (incomeMax - incomeMin)) + incomeMin;
        }
        
        return incomeMin;
      }
    }
  }
  
  // Simple threshold-based formula (e.g., author publish criteria)
  const inputs = formula.inputs as string[] | undefined;
  if (inputs && Array.isArray(inputs) && tiers && tiers.length > 0) {
    let totalScore = 0;
    for (const skillName of inputs) {
      totalScore += skills[skillName] ?? 0;
    }
    
    const sortedTiers = [...tiers].sort((a, b) => {
      const aMax = typeof a.max === 'number' ? a.max : Infinity;
      const bMax = typeof b.max === 'number' ? b.max : Infinity;
      return aMax - bMax;
    });
    
    for (const tier of sortedTiers) {
      if (typeof tier.income === 'number') {
        const max = typeof tier.max === 'number' ? tier.max : Infinity;
        if (totalScore <= max) {
          return tier.income;
        }
      }
    }
  }
  
  return 0;
}

/** Action prices advance on the session clock, not when another game rolls over. */
export function priceActionForYear(action: ActionRow, year: number): ActionRow {
  const price = (value: number) => {
    for (let step = 0; step < Math.floor(year / 3); step++) value = Math.round(value * 11 / 10);
    return Math.round(value);
  };
  const input = action.userInput as ActionUserInput | null;
  const discounts = (action.discounts ?? {}) as ActionDiscounts;
  return { ...action, cost: price(action.cost), baseCost: action.baseCost == null ? null : price(action.baseCost),
    userInput: input?.options ? { ...input, options: input.options.map((option) => option.cost === undefined ? option : { ...option, cost: price(option.cost) }) } : input,
    discounts: { ...discounts,
      ...(discounts.seniorCost === undefined ? {} : { seniorCost: price(discounts.seniorCost) }),
      ...(discounts.hasInsurance ? { hasInsurance: { ...discounts.hasInsurance, cost: price(discounts.hasInsurance.cost) } } : {}),
      ...(discounts.hasBike ? { hasBike: { ...discounts.hasBike, cost: price(discounts.hasBike.cost) } } : {}),
      ...(discounts.jobDiscounts ? { jobDiscounts: Object.fromEntries(Object.entries(discounts.jobDiscounts).map(([job, cost]) => [job, price(cost)])) } : {}),
    },
  };
}

export interface PlayerForEligibility {
  age: number;
  health: number;
  skills: Record<string, number>;
  traits: Record<string, number>;
  certifications: unknown; // string[] or CertificationEntry[] stored as JSON
  currentYear?: number;    // used for cert expiry checks
  isRetired: boolean;
  location: string;
  // Relations
  educations: Array<{ isActive: boolean; graduated: boolean; programType: string; programName?: string }>;
  housingOwnerships: Array<{
    endAge: number | null;
    housingName: string;
    improvements: unknown; // HomeImprovement[]
  }>;
  employments: Array<{
    isActive: boolean;
    isSeasonal?: boolean;
    job: { title: string };
    ptoRemaining: number;
    unpaidTimeOffRemaining: number;
  }>;
  children: Array<{ age: number; hasChildren: boolean }>;
  vehicleOwnerships: Array<{
    endAge: number | null;
    vehicle: { type: string; passengerCapacity: number };
  }>;
  // Flags set by caller
  playerFlags?: Record<string, boolean>;
}

export interface EligibilityResult {
  eligible: boolean;
  reasons: string[];
}

// ─── Action userInput / option variants ───────────────────────────────────────

export interface ActionUserInputOption {
  value: string;
  label: string;
  /** Overrides the action's flat cost when this option is selected. */
  cost?: number;
  /** Overrides the activity time blocks consumed when this option is selected. */
  timeBlocks?: number;
  /** Merged on top of the action's base `effects` when this option is selected. */
  effects?: Record<string, unknown>;
}

export interface ActionUserInput {
  type: string;
  label?: string;
  options: ActionUserInputOption[];
}

export function getSelectedOption(
  action: ActionRow,
  selectedOption?: string | null,
): ActionUserInputOption | null {
  const userInput = action.userInput as ActionUserInput | null;
  if (!userInput?.options || !selectedOption) return null;
  return userInput.options.find((o) => o.value === selectedOption) ?? null;
}

/**
 * Merge an action's base effects with the selected option's effects (if any).
 * Option-specific keys take priority so a variant can override the default.
 */
export function resolveActionEffects(
  action: ActionRow,
  selectedOption?: string | null,
): Record<string, unknown> {
  const baseEffects = (action.effects ?? {}) as Record<string, unknown>;
  const opt = getSelectedOption(action, selectedOption);
  return opt?.effects ? { ...baseEffects, ...opt.effects } : baseEffects;
}

// ─── PTO exemption ─────────────────────────────────────────────────────────────

/**
 * A player is exempt from any PTO requirement when they have no job and aren't
 * in school (nothing to "take time off" from — their time is already free),
 * or when they're retired.
 */
function isPtoExempt(player: PlayerForEligibility): boolean {
  if (player.isRetired) return true;
  const hasActiveEmployment = player.employments.some((e) => e.isActive);
  const isEnrolled = player.educations.some((e) => e.isActive && !e.graduated);
  return !hasActiveEmployment && !isEnrolled;
}

/**
 * Whether an action's blocks must actually be marked as PTO for this player —
 * combines the action's raw PTO flags with the exemption above so a jobless,
 * non-student player is never forced into a PTO choice they have no way to make.
 */
export function actionRequiresPTO(action: ActionRow, player: PlayerForEligibility): boolean {
  const reqs = (action.requirements ?? {}) as ActionRequirements;
  const rawRequiresPTO =
    action.requiresPTO === true ||
    reqs.hasPTOOrUnpaidTimeBlocks === true ||
    reqs.hasPTODaysAvailable === true ||
    (typeof reqs.ptoOrUnpaidTimeBlocks === 'number' && reqs.ptoOrUnpaidTimeBlocks > 0);
  if (!rawRequiresPTO) return false;
  return action.name === 'Take a Mental Health Day' || !isPtoExempt(player);
}

// ─── checkActionEligibility ───────────────────────────────────────────────────

/**
 * Check whether a player meets all requirements for an action.
 */
export function checkActionEligibility(
  action: ActionRow,
  player: PlayerForEligibility,
): EligibilityResult {
  const reqs = (action.requirements ?? {}) as ActionRequirements;
  const reasons: string[] = [];

  // Skills
  if (reqs.skills) {
    for (const [skill, minVal] of Object.entries(reqs.skills)) {
      if ((player.skills[skill] ?? 0) < minVal) {
        reasons.push(`Requires ${skill} >= ${minVal} (you have ${player.skills[skill] ?? 0})`);
      }
    }
  }

  // Traits
  if (reqs.traits) {
    for (const [trait, minVal] of Object.entries(reqs.traits)) {
      if ((player.traits[trait] ?? 0) < minVal) {
        reasons.push(`Requires ${trait} >= ${minVal} (you have ${player.traits[trait] ?? 0})`);
      }
    }
  }

  // Individual trait shortcuts used in some actions
  if (reqs.physicalAbility !== undefined && (player.traits.physicalAbility ?? 0) < reqs.physicalAbility) {
    reasons.push(`Requires physicalAbility >= ${reqs.physicalAbility}`);
  }
  if (reqs.compassion !== undefined && (player.traits.compassion ?? 0) < reqs.compassion) {
    reasons.push(`Requires compassion >= ${reqs.compassion}`);
  }
  if (reqs.caution !== undefined && (player.traits.caution ?? 0) < reqs.caution) {
    reasons.push(`Requires caution >= ${reqs.caution}`);
  }
  if (reqs.goodWithKids !== undefined && (player.traits.goodWithKids ?? 0) < reqs.goodWithKids) {
    reasons.push(`Requires Good with Kids >= ${reqs.goodWithKids}`);
  }
  if (reqs.patience !== undefined && (player.traits.patience ?? 0) < reqs.patience) {
    reasons.push(`Requires patience >= ${reqs.patience}`);
  }
  if (reqs.stressTolerance !== undefined && (player.traits.stressTolerance ?? 0) < reqs.stressTolerance) {
    reasons.push(`Requires stressTolerance >= ${reqs.stressTolerance}`);
  }

  // Min skill (any skill >= threshold)
  if (reqs.minSkill !== undefined) {
    const maxSkill = Math.max(...Object.values(player.skills));
    if (maxSkill < reqs.minSkill) {
      reasons.push(`Requires at least one skill >= ${reqs.minSkill}`);
    }
  }

  // Health
  if (reqs.health !== undefined && player.health < reqs.health) {
    reasons.push(`Requires health >= ${reqs.health} (you have ${player.health})`);
  }

  // Certifications — support both legacy string[] and structured CertificationEntry[]
  // A cert is valid if it exists and is not expired (expiresYear is null or >= currentYear)
  const currentYear = player.currentYear ?? 0;
  const rawCerts = (player.certifications as unknown[]) ?? [];
  const hasCert = (certType: string): boolean => {
    return rawCerts.some((c: unknown) => {
      if (typeof c === 'string') return c.toLowerCase() === certType.toLowerCase();
      if (typeof c === 'object' && c !== null) {
        const entry = c as { type: string; expiresYear: number | null };
        if (entry.type.toLowerCase() !== certType.toLowerCase()) return false;
        if (entry.expiresYear !== null && currentYear > entry.expiresYear) return false;
        return true;
      }
      return false;
    });
  };

  if (reqs.certifications && reqs.certifications.length > 0) {
    for (const cert of reqs.certifications) {
      if (!hasCert(cert)) {
        reasons.push(`Requires certification: ${cert}`);
      }
    }
  }

  // CPR cert shortcut
  if (reqs.hasCPRCert === true && !hasCert('CPR')) {
    reasons.push('Requires CPR certification');
  }
  if (reqs.hasCPRCert === false && hasCert('CPR')) {
    reasons.push('Cannot already have CPR certification');
  }

  // Age
  if (reqs.minAge !== undefined && player.age < reqs.minAge) {
    reasons.push(`Requires age >= ${reqs.minAge}`);
  }
  if (reqs.maxAge !== undefined && player.age > reqs.maxAge) {
    reasons.push(`Requires age <= ${reqs.maxAge}`);
  }

  // Enrolled in education
  const isEnrolled = player.educations.some((e) => e.isActive && !e.graduated);
  if (reqs.enrolled === true && !isEnrolled) {
    reasons.push('Requires active enrollment in school');
  }
  if (reqs.inSchool === true && !isEnrolled) {
    reasons.push('Requires active enrollment in school');
  }
  if (reqs.inSchool === false && isEnrolled) {
    reasons.push('Must not be enrolled in school');
  }

  // Eligible program types (e.g. must be actively enrolled in a bachelor's program)
  const eligibleTypes = reqs.eligibleProgramTypes ?? [];
  const eligibleNames = reqs.eligibleProgramNames ?? [];
  if ((eligibleTypes.length || eligibleNames.length) && !player.educations.some((e) =>
    e.isActive && !e.graduated && (eligibleTypes.includes(e.programType) || eligibleNames.includes(e.programName ?? '')))) {
    reasons.push(`Requires active enrollment in: ${[...eligibleTypes, ...eligibleNames].join(', ')}`);
  }

  // Requires currently owning one of a specific set of homes (e.g. a suburb house
  // large enough for a pool/remodel), based on the player's active housing.
  if (reqs.eligibleHousingNames && reqs.eligibleHousingNames.length > 0) {
    const hasEligibleHousing = player.housingOwnerships.some(
      (h) => h.endAge === null && reqs.eligibleHousingNames!.includes(h.housingName),
    );
    if (!hasEligibleHousing) {
      reasons.push('Requires owning a home');
    }
  }

  // Has pool (home improvement)
  const activeHasImprovement = (type: string) =>
    player.housingOwnerships.some((h) => {
      if (h.endAge !== null) return false;
      const improvements = (h.improvements as Array<{ type: string }>) ?? [];
      return improvements.some((imp) => imp.type === type);
    });

  if (reqs.hasPool === true && !activeHasImprovement('pool')) {
    reasons.push('Requires a pool home improvement');
  }
  if (reqs.hasPool === false && activeHasImprovement('pool')) {
    reasons.push('Already has a pool');
  }
  const hasSolar = activeHasImprovement('solar_panels') || activeHasImprovement('solarPanels');
  if (reqs.hasSolarPanels === true && !hasSolar) {
    reasons.push('Requires solar panels');
  }
  if (reqs.hasSolarPanels === false && hasSolar) {
    reasons.push('Already has solar panels');
  }

  // Location
  if (reqs.location && reqs.location !== 'both' && player.location !== reqs.location) {
    reasons.push(`Requires location: ${reqs.location}`);
  }

  // Grandkids
  if (reqs.hasGrandkids === true) {
    const hasGrandkids = player.children.some((c) => c.hasChildren);
    if (!hasGrandkids) {
      reasons.push('Requires grandchildren');
    }
  }

  // Job requirement
  if (reqs.job && reqs.job.length > 0) {
    const activeJobTitles = player.employments
      .filter((e) => e.isActive)
      .map((e) => e.job.title);
    const hasRequiredJob = reqs.job.some((j) => activeJobTitles.includes(j));
    if (!hasRequiredJob) {
      reasons.push(`Requires one of these jobs: ${reqs.job.join(', ')}`);
    }
  }

  // PTO / unpaid time blocks available
  // A player with no job and not in school is exempt — they have free time available.
  if (action.name === MENTAL_HEALTH_DAY) {
    if (!player.employments.some((job) => canTakeMentalHealthLeave(job) && job.unpaidTimeOffRemaining > 0)) {
      reasons.push('Requires unpaid leave from a scheduled job; school breaks do not qualify');
    }
  } else if (reqs.hasPTOOrUnpaidTimeBlocks === true && !isPtoExempt(player)) {
    const hasPTO = player.employments.some(
      (e) => e.isActive && (e.ptoRemaining > 0 || e.unpaidTimeOffRemaining > 0),
    );
    if (!hasPTO) {
      reasons.push('Requires available PTO or unpaid time off');
    }
  }

  if (reqs.hasPTODaysAvailable === true && !isPtoExempt(player)) {
    const hasPTO = player.employments.some((e) => e.isActive && e.ptoRemaining > 0);
    if (!hasPTO) {
      reasons.push('Requires available PTO days');
    }
  }

  // Min car seats for family (camping)
  if (reqs.minCarSeatsForFamily === true) {
    const familySize = 1 + (player.children.filter((c) => c.age < 18).length);
    const maxSeats = player.vehicleOwnerships
      .filter((v) => v.endAge === null)
      .reduce((max, v) => Math.max(max, v.vehicle.passengerCapacity), 0);
    if (maxSeats < familySize) {
      reasons.push(`Requires vehicle with at least ${familySize} seats for your family`);
    }
  }

  // Other custom flags
  const flags = player.playerFlags ?? {};
  const careerRequirements = action.requirements as Record<string, unknown> | null;
  for (const [key, label] of Object.entries({
    hasUnpublishedBook: 'Requires an unpublished book',
    writeABookTimeBlocksCompleted: 'Requires 20 writing blocks',
    hasReleasedEPOrAlbum: 'Requires a released EP or album',
    hasReleasedAlbum: 'Requires a released album',
  })) {
    if (careerRequirements?.[key] && !flags[key]) reasons.push(label);
  }
  if (reqs.other && reqs.other.length > 0) {
    for (const flag of reqs.other) {
      if (!flags[flag]) {
        reasons.push(`Requires: ${flag}`);
      }
    }
  }

  return { eligible: reasons.length === 0, reasons };
}

// ─── calculateActionCost ──────────────────────────────────────────────────────

export interface CostInput {
  action: ActionRow;
  timeBlocks: number;
  familySize: number; // player + spouse + children under 18
  playerAge: number;
  playerJobTitles: string[];
  hasInsurance: boolean;
  hasBike: boolean;
  /** Purchase price of the player's current active home, for percent-of-home-value costs (e.g. pool, solar). */
  originalHomeValue?: number;
  /** Years the player has owned their current active home, for percent-of-home-value costs. */
  yearsOwned?: number;
  /** Number of people in the household who qualify for age-based pricing. */
  seniorCount?: number;
}

/**
 * Calculate the final cost of an action after applying discounts and cost formula.
 */
export function calculateActionCost(input: CostInput): number {
  const {
    action, timeBlocks, familySize, playerAge, playerJobTitles, hasInsurance, hasBike,
    originalHomeValue, yearsOwned,
  } = input;

  const discounts = (action.discounts ?? {}) as ActionDiscounts;

  // Senior discount (age >= 65)
  const isSenior = playerAge >= 65;
  let regularCostPerUnit = action.cost;
  let seniorCostPerUnit = discounts.seniorCost ?? action.cost;

  // Job-specific free discount
  if (discounts.freeForJobs && discounts.freeForJobs.some((j) => playerJobTitles.includes(j))) {
    regularCostPerUnit = 0;
    seniorCostPerUnit = 0;
  }

  // Bike discount
  if (hasBike && discounts.hasBike !== undefined) {
    regularCostPerUnit = discounts.hasBike.cost;
    seniorCostPerUnit = discounts.hasBike.cost;
  }

  // Insurance discount
  if (hasInsurance && discounts.hasInsurance !== undefined) {
    regularCostPerUnit = discounts.hasInsurance.cost;
    seniorCostPerUnit = discounts.hasInsurance.cost;
  }

  // Job discounts map
  if (discounts.jobDiscounts) {
    for (const [jobTitle, discountedCost] of Object.entries(discounts.jobDiscounts)) {
      if (playerJobTitles.includes(jobTitle)) {
        regularCostPerUnit = discountedCost;
        seniorCostPerUnit = discountedCost;
        break;
      }
    }
  }

  const baseCostPerUnit = isSenior && action.seniorDiscount && discounts.seniorCost !== undefined
    ? seniorCostPerUnit : regularCostPerUnit;
  const seniorUnits = action.seniorDiscount && discounts.seniorCost !== undefined && input.seniorCount !== undefined
    ? Math.min(Math.max(0, input.seniorCount), familySize) : 0;
  const perPersonCost = seniorUnits > 0
    ? (regularCostPerUnit * (familySize - seniorUnits) + seniorCostPerUnit * seniorUnits) / familySize
    : baseCostPerUnit;

  // Apply cost formula
  let totalCost = 0;
  switch (action.costFormula) {
    case 'none':
      totalCost = baseCostPerUnit;
      break;
    case 'per_person':
      totalCost = perPersonCost * familySize;
      break;
    case 'per_time_block':
      totalCost = baseCostPerUnit * timeBlocks;
      break;
    case 'per_person_per_time_block':
      totalCost = perPersonCost * familySize * timeBlocks;
      break;
    case 'base_plus_per_person_per_time_block': {
      const base = action.baseCost ?? 0;
      totalCost = base + perPersonCost * familySize * timeBlocks;
      break;
    }
    case 'percent_of_home_value': {
      const effects = (action.effects ?? {}) as Record<string, unknown>;
      const basePercent = typeof effects.costBasePercent === 'number' ? effects.costBasePercent : 0;
      const perYearPercent = typeof effects.costPerYearOwnedPercent === 'number' ? effects.costPerYearOwnedPercent : 0;
      const homeValue = originalHomeValue ?? 0;
      const years = yearsOwned ?? 0;
      totalCost = (homeValue * (basePercent + perYearPercent * years)) / 100;
      break;
    }
    default:
      totalCost = baseCostPerUnit;
  }

  const surcharge = (action.effects as { tripSurcharge?: number } | null)?.tripSurcharge ?? 0;
  totalCost += surcharge;
  return Math.max(0, action.costFormula === 'percent_of_home_value' ? totalCost : Math.round(totalCost));
}

// ─── ActionHistory helpers ────────────────────────────────────────────────────

export interface ActionHistoryRecord {
  actionId: string;
  year: number;
  count: number;
  totalCost: number;
  totalTimeBlocks: number;
  lemonsEarned: number;
}

/**
 * Check if a frequency limit blocks execution.
 * Returns an error string if blocked, null if allowed.
 */
export function checkFrequencyLimit(
  action: ActionRow,
  existingHistory: ActionHistoryRecord | null,
  requested = 1,
): string | null {
  const count = (existingHistory?.count ?? 0) + requested;

  switch (action.frequency) {
    case 'once_per_year':
      if (count > 1) {
        return `${action.name} can only be done once per year`;
      }
      break;
    case 'once_per_two_years':
      // Caller must check across two years; here we just check current year
      if (count > 1) {
        return `${action.name} can only be done once every two years`;
      }
      break;
    case 'twice_per_year':
      if (count > 2) {
        return `${action.name} can only be done twice per year`;
      }
      break;
    case 'four_per_year':
      if (count > 4) return `${action.name} can only be done four times per year`;
      break;
    case 'multiple':
      // Limited but no hard cap defined — allow
      break;
    case 'unlimited':
    default:
      break;
  }

  return null;
}