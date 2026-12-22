import { Prisma } from '@prisma/client';
import { prisma } from './prisma';

type PendingWedding = {
  spouse: Prisma.InputJsonObject & { money: number; retirementSavings: number };
  loans: { principal: number; currentBalance: number; interestRate: number; minimumPayment: number; originAge: number }[];
  initialCompatibilityScore: number;
};

export async function finalizePendingMarriage(playerId: string) {
  return prisma.$transaction(async (tx) => {
    const player = await tx.player.findUniqueOrThrow({ where: { id: playerId } });
    if (!player.pendingMarriage || player.maritalStatus === 'married' || !player.isAlive) return null;
    const wedding = player.pendingMarriage as unknown as PendingWedding;
    const claimed = await tx.player.updateMany({ where: { id: playerId, updatedAt: player.updatedAt }, data: {
      maritalStatus: 'married', spouse: wedding.spouse, pendingMarriage: Prisma.DbNull,
      money: { increment: wedding.spouse.money }, retirementSavings: { increment: wedding.spouse.retirementSavings },
    } });
    if (!claimed.count) throw new Error('Pending wedding changed during year transition.');
    const compatibility = {
      currentScore: wedding.initialCompatibilityScore,
      yearlyScores: {},
      debtStressHistory: [],
      familyActionHistory: [],
      divorceWarningDeadlineYear: null,
      lastScoreLowFactors: [],
    };
    await tx.marriageCompatibility.upsert({ where: { playerId }, create: { playerId, ...compatibility }, update: compatibility });
    for (const loan of wedding.loans) await tx.loan.create({ data: { ...loan, playerId, owner: 'spouse', isJoint: false } });
    return tx.player.findUniqueOrThrow({ where: { id: playerId }, include: { loans: true } });
  });
}
