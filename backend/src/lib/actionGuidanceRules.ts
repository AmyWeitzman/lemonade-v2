export const HIGH_STRESS_THRESHOLD = 85;

export const FAMILY_MEMBER_COST_FORMULAS = ['per_person', 'per_person_per_time_block', 'base_plus_per_person_per_time_block'];

export function isPerFamilyMemberAction(action: { name: string; costFormula: string }): boolean {
  // Its per-person cost is for grandchildren, not the player's household.
  return action.name !== 'Spend Money on Grandkids' && FAMILY_MEMBER_COST_FORMULAS.includes(action.costFormula);
}
