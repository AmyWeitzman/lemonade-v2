import { annualEmploymentPay } from './actionTime';
import { calculateMandatoryExpenses, expensePlayerInclude } from './expenses';
import { calculateExpenseForecast } from './financials';
import { prisma } from './prisma';

const TARGET_PERCENTAGES = [10, 15, 20, 25, 30];

export function calculateCushion(input: {
  level: number;
  cash: number;
  retirementSavings: number;
  nextYearAge: number;
  thisYearIncome: number;
  thisYearExpenses: number;
  nextYearIncome: number;
  nextYearExpenses: number;
}) {
  const { level, nextYearExpenses } = input;
  const targetCents = Math.round(nextYearExpenses * TARGET_PERCENTAGES[level - 1]);
  const { remainingFunds } = calculateExpenseForecast({
    currentMoney: input.cash + input.thisYearIncome - input.thisYearExpenses,
    projectedIncome: input.nextYearIncome,
    retirementSavings: input.retirementSavings,
    age: input.nextYearAge,
    mandatoryExpenses: nextYearExpenses,
  });
  const currentCents = Math.round(remainingFunds * 100);
  return { level, target: targetCents / 100, current: currentCents / 100, difference: (currentCents - targetCents) / 100 };
}

export async function getFinancialCushion(playerId: string, userId?: string) {
  const player = await prisma.player.findFirst({ where: { id: playerId, userId }, include: expensePlayerInclude });
  if (!player) return null;

  const session = await prisma.gameSession.findUnique({
    where: { id: player.gameSessionId },
    select: { taxBrackets: true, currentYear: true, inflationRates: true },
  });
  if (!session) return null;

  // Forecast ongoing pay from current jobs; this year's income may already have
  // been collected or include one-time adjustments such as unpaid leave.
  const nextYearPay = player.employments.reduce((sum, job) =>
    sum + annualEmploymentPay(job.currentSalary, job.isPartTime, job.isSeasonal), 0);
  const nextYear = session.currentYear + 1;
  const nextYearAge = player.age + 1;
  const children = player.children.map((child) => ({ age: child.age + 1 }));
  if (player.birthDueYear === nextYear) {
    for (let i = 0; i < player.expectedBabies; i++) children.push({ age: 0 });
  }

  const [thisYearExpenses, nextYearExpenses] = await Promise.all([
    player.yearComplete ? null : calculateMandatoryExpenses(player, session),
    calculateMandatoryExpenses({
      ...player,
      age: nextYearAge,
      children,
      projectedIncome: nextYearPay,
      unpaidLeavePayReduction: 0,
      vehicleOwnerships: player.vehicleOwnerships.map((vehicle) => ({ ...vehicle, yearsOwned: vehicle.yearsOwned + 1 })),
    }, { ...session, currentYear: nextYear }),
  ]);

  return calculateCushion({
    level: player.financialCushionLevel,
    cash: player.money,
    retirementSavings: player.retirementSavings,
    nextYearAge,
    // Match the end-of-year payment flow: only income credited to the player is available as cash.
    thisYearIncome: player.yearComplete ? 0 : player.projectedIncome - player.unpaidLeavePayReduction,
    thisYearExpenses: thisYearExpenses?.total ?? 0,
    nextYearIncome: nextYearPay,
    nextYearExpenses: nextYearExpenses.total,
  });
}
