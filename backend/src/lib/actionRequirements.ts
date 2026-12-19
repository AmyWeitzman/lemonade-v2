/**
 * Required actions for a player this year — things they MUST do before the year
 * can end (get housing once they've aged out of / can't use their parents', get
 * transportation when they have none). The Actions page reserves the time blocks these
 * need so a player can never spend their last blocks elsewhere and get stuck.
 */
import { GET_HOUSING_ACTION, GET_TRANSPORT_ACTION } from './acquisitionActions';
import { hasCertification } from './certifications';
import { parentalHousingDeadlineReached } from './housingRules';

export const CPR_ACTION = 'Get CPR Certification';

export interface RequiredAction {
  actionName: string;
  blocks: number;
  reason: string;
}

export function discretionaryActivityBlocks(budget: { activityBlocks: number; schoolBreakBlocks: number }, required: RequiredAction[]): number {
  const reserved = required.reduce((sum, action) => sum + action.blocks, 0);
  return Math.max(0, Math.min(budget.activityBlocks, budget.activityBlocks + budget.schoolBreakBlocks - reserved));
}

const GET_HOUSING_BLOCKS = 2;
const GET_TRANSPORT_BLOCKS = 2;

export interface RequiredActionsInput {
  currentYear: number;
  /** Active HousingOwnership.housing.type, or null if the player has no home. */
  activeHousingType: string | null;
  /** parentContributions.maxParentAge: null = never, -1 = always, N = until age N. */
  parentMaxAge: number | null | undefined;
  age: number;
  couchSurfYearsUsed: number;
  /** Player owns an active, non-spouse vehicle (incl. a gifted car or bike). */
  hasVehicle: boolean;
  household?: { maritalStatus: string; children: { age: number }[] };
  activeHousingLimits?: { name: string; maxOccupancy: number; maxKids: number };
  householdVehicles?: { name: string; passengerCapacity: number }[];
  player?: { certifications: unknown; employments: { isActive: boolean; job: { title: string; requirements: unknown } }[] };
}

export function getRequiredActions(input: RequiredActionsInput): RequiredAction[] {
  const required: RequiredAction[] = [];

  const agedOutOfParents =
    input.activeHousingType === 'parent' &&
    parentalHousingDeadlineReached(input.age, input.parentMaxAge);
  const couchExpired =
    input.activeHousingType === 'couch' && input.couchSurfYearsUsed >= 2;
  const capacity = getCapacityIssues(input);
  const capacityReason = capacity.find((issue) => issue.actionName === GET_HOUSING_ACTION)?.reason;
  const housingRequired = !input.activeHousingType || agedOutOfParents || couchExpired || !!capacityReason;

  if (housingRequired) {
    required.push({
      actionName: GET_HOUSING_ACTION,
      blocks: GET_HOUSING_BLOCKS,
      reason: agedOutOfParents
        ? input.parentMaxAge === null ? 'Your parents can’t offer you a place to stay.' : `Your parents expect you to move out by age ${input.parentMaxAge}. Choose new housing this year.`
        : couchExpired
          ? 'You’ve reached the two-year limit on your friend’s couch.'
          : capacityReason ?? (input.parentMaxAge === null ? 'Your parents can’t offer you a place to stay.' :
            parentalHousingDeadlineReached(input.age, input.parentMaxAge)
              ? `Your parents expected you to move out by age ${input.parentMaxAge}.`
              : 'You aren’t living anywhere yet. If eligible, you can choose Parents’ Place.'),
    });
  }

  if (!input.hasVehicle) {
    required.push({
      actionName: GET_TRANSPORT_ACTION,
      blocks: GET_TRANSPORT_BLOCKS,
      reason: 'You don’t have a vehicle or transit pass yet.',
    });
  } else {
    const transport = capacity.find((issue) => issue.actionName === GET_TRANSPORT_ACTION);
    if (transport) required.push({ ...transport, blocks: GET_TRANSPORT_BLOCKS });
  }

  if (input.player && !hasCertification(input.player, 'cpr', input.currentYear)) {
    const jobs = input.player.employments.filter(({ isActive, job }) => {
      const certs = (job.requirements as { certifications?: string[] } | null)?.certifications;
      return isActive && certs?.some((cert) => cert.toLowerCase() === 'cpr');
    });
    if (jobs.length) required.push({ actionName: CPR_ACTION, blocks: 0,
      reason: `Your ${jobs.map(({ job }) => job.title).join(', ')} job requires current CPR.` });
  }
  return required;
}

export function getCapacityIssues(input: Pick<RequiredActionsInput, 'household' | 'activeHousingLimits' | 'householdVehicles'>, upcoming?: {
  babies: number; spouseLeaving?: boolean;
}): Omit<RequiredAction, 'blocks'>[] {
  if (!input.household) return [];
  const { household, activeHousingLimits: home, householdVehicles = [] } = input;
  const kids = household.children.filter((child) => child.age + Number(!!upcoming) < 18).length + (upcoming?.babies ?? 0);
  const people = 1 + Number(household.maritalStatus === 'married' && !upcoming?.spouseLeaving) + kids;
  const expecting = upcoming ? `Expecting ${upcoming.babies === 1 ? 'a baby' : `${upcoming.babies} babies`} next year. ` : '';
  const issues: Omit<RequiredAction, 'blocks'>[] = [];
  if (home) {
    const reason = home.maxKids >= 0 && kids > home.maxKids
      ? home.maxKids === 0 ? `${home.name} doesn’t allow children.` : `${home.name} allows ${home.maxKids} ${home.maxKids === 1 ? 'child' : 'children'}; you ${upcoming ? 'will have' : 'have'} ${kids} under 18.`
      : people > home.maxOccupancy ? `${home.name} fits ${home.maxOccupancy}; your household ${upcoming ? 'will have' : 'has'} ${people} people.` : null;
    if (reason) issues.push({ actionName: GET_HOUSING_ACTION, reason: expecting + reason });
  }

  const largest = householdVehicles.reduce<(typeof householdVehicles)[number] | undefined>((best, vehicle) =>
    !best || vehicle.passengerCapacity > best.passengerCapacity ? vehicle : best, undefined);
  if (largest && largest.passengerCapacity < people) {
    issues.push({ actionName: GET_TRANSPORT_ACTION,
      reason: `${expecting}${largest.name} seats ${largest.passengerCapacity}; your household ${upcoming ? 'will need' : 'needs'} ${people} seats.` });
  }
  return issues;
}

export function getHouseholdVehicles(player: { maritalStatus: string; vehicleOwnerships: {
  endAge: number | null; isSpouseVehicle: boolean; vehicle: { name: string; passengerCapacity: number };
}[] }, spouseLeaving = false) {
  return player.vehicleOwnerships.filter((v) => v.endAge === null &&
    (!v.isSpouseVehicle || (player.maritalStatus === 'married' && !spouseLeaving))).map((v) => v.vehicle);
}
