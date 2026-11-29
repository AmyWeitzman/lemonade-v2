export const TRY_FOR_CHILD_ACTION = 'Try to Have Child';

function ageBand(age: number): number {
  return age <= 30 ? 0 : age <= 35 ? 1 : age <= 40 ? 2 : 3;
}

export function rollConception(age: number, random = Math.random): number {
  if (age > 45 || random() >= [0.95, 0.8, 0.6, 0.25][ageBand(age)]) return 0;
  const multiples = random();
  return multiples < 0.01 ? 3 : multiples < 0.06 ? 2 : 1;
}

export function rollBirths(expectedBabies: number, age: number, random = Math.random): number {
  const chance = [0.97, 0.93, 0.85, 0.6][ageBand(age)];
  return Array.from({ length: expectedBabies }, () => Number(random() < chance)).reduce((sum, born) => sum + born, 0);
}
