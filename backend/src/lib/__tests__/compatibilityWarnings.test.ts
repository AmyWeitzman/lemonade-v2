import { describe, expect, it } from 'vitest';
import {
  calculateMarriageCompatibility,
  marriageCompatibilityLowFactors,
  type CompatibilityInput,
} from '../relationships';
import { evaluateCompatibilityWarning } from '../compatibilityWarnings';
import { compatibilityActionNames } from '../actionGuidanceRules';

const strongMarriage: CompatibilityInput = {
  year: 2,
  debtStressHistory: [false, false],
  familyActionHistory: [2, 2],
  hasKidsUnder18: false,
  currentStress: 50,
  compassion: 80,
  patience: 80,
  stressTolerance: 60,
  communication: 80,
};

describe('marriage compatibility low factors', () => {
  it('does not mark factors that already earn their bonus', () => {
    expect(calculateMarriageCompatibility(strongMarriage)).toBe(10);
    expect(marriageCompatibilityLowFactors(strongMarriage)).toEqual([]);
  });

  it('identifies only the factors below their thresholds', () => {
    const low = marriageCompatibilityLowFactors({
      ...strongMarriage,
      debtStressHistory: [true, false],
      familyActionHistory: [0, 0],
      currentStress: 90,
      compassion: 79,
      patience: 79,
      stressTolerance: 59,
      communication: 79,
    });

    expect(low).toEqual([
      'debt',
      'stress',
      'family',
      'compassion',
      'patience',
      'stressTolerance',
      'communication',
    ]);
    expect(marriageCompatibilityLowFactors({
      ...strongMarriage,
      familyActionHistory: [1, 0],
      hasKidsUnder18: true,
    })).toEqual([]);
  });
});

describe('evaluateCompatibilityWarning', () => {
  const base = {
    currentScore: 3,
    previousScore: 3,
    currentYear: 4,
    warningDeadlineYear: null,
  };

  it('starts a two-year warning only after two low scores and a successful roll', () => {
    expect(evaluateCompatibilityWarning({ ...base, random: 0.49 })).toEqual({
      action: 'warn',
      deadlineYear: 6,
    });
    expect(evaluateCompatibilityWarning({ ...base, random: 0.5 }).action).toBe('none');
    expect(evaluateCompatibilityWarning({ ...base, previousScore: null, random: 0 }).action).toBe('none');
    expect(evaluateCompatibilityWarning({ ...base, previousScore: 4, random: 0 }).action).toBe('none');
  });

  it('clears the warning when compatibility recovers', () => {
    expect(evaluateCompatibilityWarning({
      currentScore: 4,
      previousScore: 3,
      currentYear: 5,
      warningDeadlineYear: 6,
    })).toEqual({ action: 'clear', deadlineYear: null });
  });

  it('files for divorce only after the two-year grace period expires', () => {
    expect(evaluateCompatibilityWarning({
      currentScore: 3,
      previousScore: 3,
      currentYear: 5,
      warningDeadlineYear: 6,
    })).toEqual({ action: 'none', deadlineYear: 6 });

    expect(evaluateCompatibilityWarning({
      currentScore: 3,
      previousScore: 3,
      currentYear: 6,
      warningDeadlineYear: 6,
    })).toEqual({ action: 'file', deadlineYear: null });
  });
});

describe('compatibilityActionNames', () => {
  const actions = [
    { name: 'Volunteer', costFormula: 'none' },
    { name: 'Join Toastmasters', costFormula: 'none' },
    { name: 'See a Therapist', costFormula: 'none' },
    { name: 'Go to the Zoo', costFormula: 'per_person_per_time_block' },
    { name: 'Get Divorced', costFormula: 'by_compatibility_score' },
    { name: 'Find a Job', costFormula: 'none' },
  ];

  it('only includes actions for the low factors', () => {
    expect(compatibilityActionNames(['compassion'], actions)).toEqual(['Volunteer']);
    expect(compatibilityActionNames(['communication'], actions)).toEqual(['Join Toastmasters']);
    expect(compatibilityActionNames(['family'], actions)).toEqual(['Go to the Zoo']);
  });

  it('combines and deduplicates actions for multiple low factors', () => {
    expect(compatibilityActionNames(['compassion', 'stressTolerance'], actions)).toEqual([
      'Volunteer',
      'See a Therapist',
    ]);
  });
});