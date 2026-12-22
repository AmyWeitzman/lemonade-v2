export const HIGH_STRESS_THRESHOLD = 85;

export const FAMILY_MEMBER_COST_FORMULAS = ['per_person', 'per_person_per_time_block', 'base_plus_per_person_per_time_block'];

export function isPerFamilyMemberAction(action: { name: string; costFormula: string }): boolean {
  // Its per-person cost is for grandchildren, not the player's household.
  return action.name !== 'Spend Money on Grandkids' && FAMILY_MEMBER_COST_FORMULAS.includes(action.costFormula);
}

export const COMPATIBILITY_RECOMMENDATION_REASON =
  "Your marriage compatibility is too low. If you don't improve it, your spouse might file for divorce.";

const COMPATIBILITY_ACTIONS: Record<string, string[]> = {
  stress: [
    'See a Therapist',
    'Take a Mental Health Day',
    'Take a Yoga Class',
    'Go to the Gym',
    'Travel Locally',
    'Travel Domestically',
    'Travel Internationally',
    'Relax',
  ],
  communication: [
    'Join Toastmasters',
    'Attend Life Skills Seminar',
    'Learn a New Language',
  ],
  compassion: [
    'Volunteer',
    "Coach Children's Sports Team",
    'Babysit',
  ],
  patience: [
    'Take a Martial Arts Class',
    'Babysit',
  ],
  stressTolerance: [
    'See a Therapist',
    'Attend Life Skills Seminar',
    'Get CPR Certification',
  ],
};

export function compatibilityActionNames(
  lowFactors: string[],
  actions: Array<{ name: string; costFormula: string }>,
): string[] {
  const available = new Set(actions.map((action) => action.name));
  const names = new Set<string>();
  const add = (actionNames: string[]) => {
    for (const name of actionNames) {
      if (available.has(name)) names.add(name);
    }
  };

  for (const factor of lowFactors) {
    add(COMPATIBILITY_ACTIONS[factor] ?? []);
  }

  if (lowFactors.includes('family')) {
    for (const action of actions) {
      if (isPerFamilyMemberAction(action) || action.name === 'Spend Time with Grandkids') {
        names.add(action.name);
      }
    }
  }

  return [...names];
}
