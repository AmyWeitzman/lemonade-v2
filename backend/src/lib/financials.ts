/**
 * Financial Calculation Engine
 *
 * Pure/deterministic functions — no DB writes. Callers persist changes.
 *
 * Requirements: Req 6 (financial system), Req 12 (housing costs), Req 37 (taxes),
 *               Req 39 (debt stress), Req 40 (expense forecast)
 */

import type { RetirementTransaction } from '@prisma/client';
import { calculateAnnualHousingCosts, type HomeImprovement, type HousingRow } from './housing';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TaxBracket {
  minIncome: number;
  maxIncome: number | null;
  rate: number;
  filingStatus: 'single' | 'married';
}

export interface LoanInput {
  id: string;
  currentBalance: number;
  interestRate: number; // decimal, e.g. 0.08
  owner: string; // 'player' | 'spouse'
  isJoint: boolean;
}

export interface LoanResult {
  id: string;
  newBalance: number;
  interestCharged: number;
  minimumPayment: number; // 5% of new balance
}

export interface TaxInput {
  /** Combined taxable income (salary + any other income) */
  income: number;
  filingStatus: 'single' | 'married';
  taxBrackets: TaxBracket[];
}

export interface TaxResult {
  taxableIncome: number;
  baseTax: number;
  earlyWithdrawalPenalty: number;
  totalTax: number;
  effectiveRate: number;
  bracketBreakdown: Array<{
    rate: number;
    incomeInBracket: number;
    taxInBracket: number;
  }>;
}

export interface TaxPrepFeeInput {
  age: number;
  filingStatus: 'single' | 'married';
  income: number;
  hasLoans: boolean;
  jobCount: number;
  /** True if player or spouse has accounting experience */
  hasAccountingExperience: boolean;
}

export interface RetirementInterestInput {
  playerId: string;
  currentBalance: number;
  year: number;
  age: number;
}

export interface RetirementInterestResult {
  newBalance: number;
  interestEarned: number;
  transaction: Omit<RetirementTransaction, 'id' | 'createdAt'>;
}

export interface ExpenseForecastInput {
  currentMoney: number;
  projectedIncome: number;
  retirementSavings: number;
  age: number;
  /** All mandatory expenses for the forecast year (pre-calculated by caller) */
  mandatoryExpenses: number;
}

export interface ExpenseForecastResult {
  availableFunds: number;
  totalExpenses: number;
  remainingFunds: number;
  stressImpact: number; // 0, 1, 3, or 5
  canAfford: boolean;
}

// ─── Tax Calculation ──────────────────────────────────────────────────────────

/**
 * Calculate progressive income taxes.
 * Married players file jointly (combined income, married brackets).
 *
 * Note: Early retirement withdrawal penalties are NOT applied here. They are
 * tracked separately and added to expenses in the following year (Req 37.8).
 */
export function calculateTaxes(input: TaxInput): TaxResult {
  const { income, filingStatus, taxBrackets } = input;

  const brackets = taxBrackets
    .filter((b) => b.filingStatus === filingStatus)
    .sort((a, b) => a.minIncome - b.minIncome);

  const taxableIncome = Math.max(0, income);
  let baseTax = 0;
  const bracketBreakdown: TaxResult['bracketBreakdown'] = [];

  for (let i = 0; i < brackets.length; i++) {
    const bracket = brackets[i];
    if (!bracket || taxableIncome <= bracket.minIncome) break;

    const bracketMax = bracket.maxIncome ?? Infinity;
    const incomeInBracket = Math.min(taxableIncome, bracketMax) - bracket.minIncome;
    if (incomeInBracket <= 0) continue;

    const taxInBracket = incomeInBracket * bracket.rate;
    baseTax += taxInBracket;
    bracketBreakdown.push({ rate: bracket.rate, incomeInBracket, taxInBracket });
  }

  const totalTax = baseTax;
  const effectiveRate = taxableIncome > 0 ? totalTax / taxableIncome : 0;

  return {
    taxableIncome,
    baseTax,
    earlyWithdrawalPenalty: 0,
    totalTax,
    effectiveRate,
    bracketBreakdown,
  };
}

export const CHARITY_TAX_CREDIT_LIMIT = 1000;

export function applyCharityTaxCredit(taxBeforeCredit: number, donations: number) {
  const tax = Math.max(0, taxBeforeCredit);
  const charityTaxCredit = Math.min(
    CHARITY_TAX_CREDIT_LIMIT,
    Math.max(0, donations),
    tax,
  );
  return {
    taxBeforeCredit: tax,
    charityTaxCredit,
    taxes: Math.max(0, tax - charityTaxCredit),
  };
}

// ─── Default Tax Brackets ─────────────────────────────────────────────────────

/**
 * US 2024-style progressive tax brackets (starting values before inflation adjustments).
 * Brackets shift up $15,000 every 5 years (Req 37.4).
 */
export const DEFAULT_TAX_BRACKETS: TaxBracket[] = [
  // Single filers
  { minIncome: 0, maxIncome: 11600, rate: 0.10, filingStatus: 'single' },
  { minIncome: 11600, maxIncome: 47150, rate: 0.12, filingStatus: 'single' },
  { minIncome: 47150, maxIncome: 100525, rate: 0.22, filingStatus: 'single' },
  { minIncome: 100525, maxIncome: 191950, rate: 0.24, filingStatus: 'single' },
  { minIncome: 191950, maxIncome: 243725, rate: 0.32, filingStatus: 'single' },
  { minIncome: 243725, maxIncome: 609350, rate: 0.35, filingStatus: 'single' },
  { minIncome: 609350, maxIncome: null, rate: 0.37, filingStatus: 'single' },
  // Married filing jointly
  { minIncome: 0, maxIncome: 23200, rate: 0.10, filingStatus: 'married' },
  { minIncome: 23200, maxIncome: 94300, rate: 0.12, filingStatus: 'married' },
  { minIncome: 94300, maxIncome: 201050, rate: 0.22, filingStatus: 'married' },
  { minIncome: 201050, maxIncome: 383900, rate: 0.24, filingStatus: 'married' },
  { minIncome: 383900, maxIncome: 487450, rate: 0.32, filingStatus: 'married' },
  { minIncome: 487450, maxIncome: 731200, rate: 0.35, filingStatus: 'married' },
  { minIncome: 731200, maxIncome: null, rate: 0.37, filingStatus: 'married' },
];

/**
 * Shift all tax bracket thresholds up by $15,000 (keeping lowest bracket at $0).
 * Called every 5 years (Req 37.4 / Req 37.5).
 */
export function shiftTaxBrackets(brackets: TaxBracket[]): TaxBracket[] {
  return brackets.map((bracket, index) => {
    // Group brackets by filingStatus; first bracket of each group stays at $0
    const isFirstInGroup =
      index === 0 || brackets[index - 1]?.filingStatus !== bracket.filingStatus;
    return {
      ...bracket,
      minIncome: isFirstInGroup ? 0 : bracket.minIncome + 15000,
      maxIncome: bracket.maxIncome !== null ? bracket.maxIncome + 15000 : null,
    };
  });
}

// ─── Tax Preparation Fee ──────────────────────────────────────────────────────

/**
 * Calculate tax preparation fee (Req 6.9–6.11).
 *
 * Free ("simple return") when ALL of:
 *   - exactly 1 job
 *   - age < 65
 *   - income < $100k (single) or < $200k (married)
 *   - no loans
 *
 * Also free if player or spouse has accounting experience.
 * Otherwise $1,600.
 */
export function calculateTaxPreparationFee(input: TaxPrepFeeInput): number {
  if (input.hasAccountingExperience) return 0;
  if (input.jobCount === 0) return 0; // no job = no fee

  const incomeThreshold = input.filingStatus === 'married' ? 200000 : 100000;
  const isSimpleReturn =
    input.jobCount === 1 &&
    input.age < 65 &&
    input.income < incomeThreshold &&
    !input.hasLoans;

  return isSimpleReturn ? 0 : 1600;
}

// ─── Loan Interest ────────────────────────────────────────────────────────────

/**
 * Apply 8% annual interest to each loan and calculate the 5% minimum payment (Req 6.4–6.5).
 * Returns updated balances — does NOT mutate inputs.
 */
export function applyLoanInterest(loans: LoanInput[]): LoanResult[] {
  return loans.map((loan) => {
    const interestCharged = loan.currentBalance * loan.interestRate;
    const newBalance = loan.currentBalance + interestCharged;
    const minimumPayment = newBalance * 0.05;
    return {
      id: loan.id,
      newBalance,
      interestCharged,
      minimumPayment,
    };
  });
}

// ─── Credit Limit ─────────────────────────────────────────────────────────────

/**
 * A player's total outstanding debt may not exceed this via manual loans.
 * Formula: 4× household annual income, floored at $15,000 so an unemployed
 * player can still borrow a modest amount to get on their feet. Auto-loans that
 * cover an unpayable minimum payment bypass this but are flagged to the player.
 */
export const MIN_CREDIT_LIMIT = 15000;
export const CREDIT_LIMIT_INCOME_MULTIPLE = 4;

export interface CreditLimitInput {
  /** Player's own annual income (active salary, or projected income if higher). */
  annualIncome: number;
  /** Spouse's annual salary if married, else 0. */
  spouseIncome: number;
}

export function calculateCreditLimit(input: CreditLimitInput): number {
  const household = Math.max(0, input.annualIncome) + Math.max(0, input.spouseIncome);
  return Math.max(MIN_CREDIT_LIMIT, CREDIT_LIMIT_INCOME_MULTIPLE * household);
}

/** Total outstanding debt across the player's own loans plus any spouse/joint loans. */
export function sumLoanBalances(
  playerLoans: Array<{ currentBalance: number }>,
  spouseLoans: Array<{ currentBalance: number }> = [],
): number {
  const sum = (loans: Array<{ currentBalance: number }>) =>
    loans.reduce((s, l) => s + l.currentBalance, 0);
  return sum(playerLoans) + sum(spouseLoans);
}

// ─── Retirement Interest ──────────────────────────────────────────────────────

/**
 * Apply 5% annual interest to retirement savings and record the transaction (Req 15.3).
 * Returns the new balance and a transaction record ready to be inserted.
 */
export function applyRetirementInterest(input: RetirementInterestInput): RetirementInterestResult {
  const interestEarned = input.currentBalance * 0.05;
  const newBalance = input.currentBalance + interestEarned;

  const transaction: Omit<RetirementTransaction, 'id' | 'createdAt'> = {
    playerId: input.playerId,
    year: input.year,
    age: input.age,
    type: 'interest',
    amount: interestEarned,
    balanceAfter: newBalance,
    reason: 'Annual 5% retirement interest',
  };

  return { newBalance, interestEarned, transaction };
}

// ─── Annual Housing Costs ─────────────────────────────────────────────────────

export interface AnnualHousingCostInput {
  housing: HousingRow;
  occupants: number;
  isRental: boolean;
  hasHomeInsurance: boolean;
  improvements: HomeImprovement[];
}

/**
 * Calculate annual housing costs for the expense calculation.
 * Delegates to the housing lib — re-exported here so the financial engine
 * has a single entry point for all expense types.
 */
export function calculateAnnualHousingExpense(input: AnnualHousingCostInput): {
  rent: number;
  utilities: number;
  insurance: number;
  poolMaintenance: number;
  total: number;
} {
  return calculateAnnualHousingCosts(input);
}

// ─── Expense Forecast ─────────────────────────────────────────────────────────

export const PENALTY_FREE_RETIREMENT_AGE = 65;

export function accessibleRetirementSavings(age: number, balance: number): number {
  return age >= PENALTY_FREE_RETIREMENT_AGE ? balance : 0;
}

/**
 * Project whether the player can afford the forecast year's mandatory expenses (Req 40).
 *
 * Available funds include retirement savings only when accessible without penalty.
 * Stress impact thresholds:
 *   remaining <= $1,000  → +5% stress
 *   remaining <= $5,000  → +3% stress
 *   remaining <= $10,000 → +1% stress
 */
export function calculateExpenseForecast(input: ExpenseForecastInput): ExpenseForecastResult {
  const availableFunds = input.currentMoney + input.projectedIncome + accessibleRetirementSavings(input.age, input.retirementSavings);
  const totalExpenses = input.mandatoryExpenses;
  const remainingFunds = availableFunds - totalExpenses;

  let stressImpact = 0;
  if (remainingFunds <= 1000) stressImpact = 5;
  else if (remainingFunds <= 5000) stressImpact = 3;
  else if (remainingFunds <= 10000) stressImpact = 1;

  return {
    availableFunds,
    totalExpenses,
    remainingFunds,
    stressImpact,
    canAfford: remainingFunds >= 0,
  };
}
