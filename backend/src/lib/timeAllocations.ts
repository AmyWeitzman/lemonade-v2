import type { Prisma } from '@prisma/client';
import type { BudgetPlayer, getActionTimeBudget } from './actionTimeBudget';
import { readGoodDeedResponses } from './goodDeeds';

export const timeCategories = ['sleep', 'work', 'school', 'family', 'homeAuto', 'activities', 'emergency', 'goodDeeds', 'unused'] as const;
export type TimeCategory = typeof timeCategories[number];
export type TimeBucket = { category: TimeCategory; subgroup: string };
export type TimeAllocation = TimeBucket & { label: string; blocks: number; actionTags?: string[] };
type Action = { name: string; category: unknown; effects: unknown; costFormula: string; userInput?: unknown };

export function actionTimeBucket(action: Action, householdSize = 1): TimeBucket {
  const tags = Array.isArray(action.category) ? action.category as string[] : [];
  const effects = (action.effects ?? {}) as Record<string, unknown>;
  const options = (action.userInput as { options?: { effects?: Record<string, unknown> }[] } | null)?.options ?? [];
  const earnsMoney = (value: Record<string, unknown>) =>
    ['income', 'incomePerBlock', 'teacherIncome', 'professorIncome', 'salaryFormula'].some((key) => !!value[key]);
  if (action.name === 'Find a Job') return { category: 'work', subgroup: 'Job search' };
  if (earnsMoney(effects) || options.some(({ effects }) => effects && earnsMoney(effects))) return { category: 'work', subgroup: 'Paid actions' };
  if (effects.isGoodDeedOpportunity === true && effects.isGoodDeedOpportunityOnCompletion !== true) return { category: 'goodDeeds', subgroup: 'Actions' };
  if (tags.includes('schoolwork') || tags.includes('education')) return { category: 'school', subgroup: tags.includes('schoolwork') ? 'Schoolwork' : 'Education' };
  if (action.name === 'Get Housing') return { category: 'homeAuto', subgroup: 'Housing' };
  if (action.name === 'Get Transportation') return { category: 'homeAuto', subgroup: 'Transportation' };
  if (tags.includes('family') || (householdSize >= 2 && action.costFormula.includes('per_person'))) {
    return { category: 'family', subgroup: tags.includes('family') && tags.includes('animals') ? 'Pets' : action.name === 'Get Childcare' ? 'Childcare' : 'Family actions' };
  }
  return { category: 'activities', subgroup: tags[0]?.replace(/(^|-)(\w)/g, (_, prefix: string, letter: string) => `${prefix ? ' ' : ''}${letter.toUpperCase()}`) ?? 'Other' };
}

export function mandatoryTimeItems(player: BudgetPlayer, time: Awaited<ReturnType<typeof getActionTimeBudget>>): TimeAllocation[] {
  const { breakdown } = time;
  const jobs = player.employments.filter((job) => job.isActive);
  const commuteJobs = jobs.filter((job) => (job.chosenLocation ?? player.location) !== player.location);
  const children = player.children.filter(({ age }) => age < 18).length;
  const pets = player.pets.filter(({ isAlive }) => isAlive).length;
  const items: TimeAllocation[] = [
    { category: 'sleep', subgroup: 'Sleep', label: 'Sleep', blocks: breakdown.sleep },
    { category: 'work', subgroup: 'Commute', label: commuteJobs.map(({ job }) => job.title).join(', ') || 'Job commute', blocks: breakdown.commute },
    { category: 'family', subgroup: 'Childcare', label: `Care for ${children} ${children === 1 ? 'child' : 'children'}`, blocks: breakdown.childcare },
    { category: 'family', subgroup: 'Pets', label: `Care for ${pets} ${pets === 1 ? 'pet' : 'pets'}`, blocks: breakdown.pets },
    { category: 'homeAuto', subgroup: 'Moving', label: 'Moving from a friend’s couch', blocks: breakdown.moving },
  ];
  let workLeft = breakdown.work;
  const jobsWithTime = jobs.map((job) => {
    const scheduled = job.isSeasonal ? Math.ceil(job.job.timeBlocks / 4) : job.job.timeBlocks;
    const paidSchedule = Math.max(0, (job.isPartTime ? Math.ceil(scheduled / 2) : scheduled) - (job.ptoUsed ?? 0));
    const unpaidLeave = job.isSeasonal ? 0 : Math.max(0, 2 - job.unpaidTimeOffRemaining);
    return { job, paidSchedule, unpaidLeave };
  });
  let unpaidLeft = time.unpaidUsed;
  for (const { job, paidSchedule, unpaidLeave } of jobsWithTime) {
    const used = Math.min(unpaidLeft, unpaidLeave, paidSchedule);
    unpaidLeft -= used;
    const blocks = Math.min(workLeft, paidSchedule - used);
    workLeft -= blocks;
    items.push({ category: 'work', subgroup: job.isPartTime ? 'Part-time jobs' : 'Full-time jobs', label: job.job.title, blocks });
  }
  return items.filter(({ blocks }) => blocks > 0);
}

export async function recordedTimeByYear(db: Prisma.TransactionClient, playerId: string, gameSessionId: string, year?: number) {
  const [actions, events] = await Promise.all([
    db.actionHistory.findMany({ where: { playerId, year, totalTimeBlocks: { gt: 0 } },
      select: { year: true, totalTimeBlocks: true, familyTimeBlocks: true, action: { select: actionTimeSelect } } }),
    db.cardEvent.findMany({ where: { year, player: { gameSessionId }, OR: [{ playerId }, { card: { isGoodDeedOpportunity: true } }] },
      select: { year: true, playerId: true, effectsApplied: true, goodDeedResponses: true,
        card: { select: { name: true, goodDeedOptions: true } } } }),
  ]);
  const byYear = new Map<number, TimeAllocation[]>();
  const add = (year: number, item: TimeAllocation) => {
    if (item.blocks <= 0) return;
    const items = byYear.get(year) ?? [];
    items.push(item);
    byYear.set(year, items);
  };
  for (const row of actions) {
    const family = Math.min(row.familyTimeBlocks, row.totalTimeBlocks);
    const actionTags = Array.isArray(row.action.category) ? row.action.category.filter((tag): tag is string => typeof tag === 'string') : [];
    add(row.year, { ...actionTimeBucket(row.action), label: row.action.name, blocks: row.totalTimeBlocks - family, actionTags });
    add(row.year, { category: 'family', subgroup: 'Family actions', label: row.action.name, blocks: family, actionTags });
  }
  for (const event of events) {
    if (event.playerId === playerId) {
      const blocks = (event.effectsApplied as { timeBlocksLost?: number } | null)?.timeBlocksLost ?? 0;
      add(event.year, { category: 'emergency', subgroup: 'Life events', label: event.card.name, blocks });
      continue;
    }
    const options = Array.isArray(event.card.goodDeedOptions) ? event.card.goodDeedOptions as { description?: string }[] : [];
    for (const response of readGoodDeedResponses(event.goodDeedResponses)) {
      if (response.playerId !== playerId || !response.accepted) continue;
      const description = options[response.optionIndex ?? -1]?.description;
      add(event.year, { category: 'goodDeeds', subgroup: 'Helped another player', blocks: response.timeBlocks ?? 0,
        label: description ? `${description} (${event.card.name})` : event.card.name });
    }
  }
  return byYear;
}

export const actionTimeSelect = { name: true, category: true, effects: true, costFormula: true, userInput: true } as const;

export async function currentTimeItems(db: Prisma.TransactionClient, player: BudgetPlayer & { gameSessionId: string },
  year: number, time: Awaited<ReturnType<typeof getActionTimeBudget>>) {
  const recorded = await recordedTimeByYear(db, player.id, player.gameSessionId, year);
  return [...mandatoryTimeItems(player, time), ...(recorded.get(year) ?? [])];
}

export function summarizeTime(items: TimeAllocation[], total: number, partial = false) {
  const totals = Object.fromEntries(timeCategories.map((category) => [category, 0])) as Record<TimeCategory, number | null>;
  for (const { category, blocks } of items) totals[category] = (totals[category] ?? 0) + blocks;
  totals.unused = Math.max(0, total - items.reduce((sum, item) => sum + item.blocks, 0));
  if (partial) {
    // Old records don't preserve job schedules, household care, or couch time.
    for (const category of ['work', 'family', 'homeAuto'] as const) if (!totals[category]) totals[category] = null;
    totals.unused = null;
  }
  return totals;
}
