export type CompatibilityWarningAction = 'none' | 'warn' | 'clear' | 'file';

export interface CompatibilityWarningInput {
  currentScore: number;
  previousScore: number | null;
  currentYear: number;
  warningDeadlineYear: number | null;
  random?: number;
}

export interface CompatibilityWarningResult {
  action: CompatibilityWarningAction;
  deadlineYear: number | null;
}

export function evaluateCompatibilityWarning({
  currentScore,
  previousScore,
  currentYear,
  warningDeadlineYear,
  random = Math.random(),
}: CompatibilityWarningInput): CompatibilityWarningResult {
  if (warningDeadlineYear !== null) {
    if (currentScore >= 4) {
      return { action: 'clear', deadlineYear: null };
    }
    if (currentYear >= warningDeadlineYear) {
      return { action: 'file', deadlineYear: null };
    }
    return { action: 'none', deadlineYear: warningDeadlineYear };
  }

  const lowForTwoYears = currentScore <= 3 && previousScore !== null && previousScore <= 3;
  if (lowForTwoYears && random < 0.5) {
    return { action: 'warn', deadlineYear: currentYear + 2 };
  }

  return { action: 'none', deadlineYear: null };
}