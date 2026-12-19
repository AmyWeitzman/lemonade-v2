export const COUCH_MOVING_BLOCKS = 1;
export const COUCH_STRESS = 20;

export function parentalHousingDeadlineReached(age: number, maxAge: number | null | undefined): boolean {
  return maxAge === null || (typeof maxAge === 'number' && maxAge >= 0 && age >= maxAge);
}

export function canStartWithParents(year: number, age: number, maxParentAge: number | null | undefined): boolean {
  return year === 0 && typeof maxParentAge === 'number' && !parentalHousingDeadlineReached(age, maxParentAge);
}
