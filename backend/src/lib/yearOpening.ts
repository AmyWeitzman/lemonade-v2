import { getBadDeedMultiplier, getGoodDeedMultiplier } from './cards';

export const YEAR_OPENING = 'year_opening';
export const YEAR_OPENING_PENDING = 'year_opening_pending';
export const YEAR_OPENING_SEEN = 'year_opening_seen';
export const openingCardId = (playerId: string, year: number) => `opening-${playerId}-${year}`;

export function annualDeedAmounts(goodCount: number, badCount: number, personalLemons: number) {
  const goodMultiplier = getGoodDeedMultiplier(goodCount);
  const badMultiplier = getBadDeedMultiplier(badCount);
  return { goodMultiplier, badMultiplier, reward: 2 * goodMultiplier, loss: Math.min(badMultiplier, Math.max(0, personalLemons)) };
}

export function isReminder(notification: { type: string; actionRequired: boolean; title: string }) {
  if (/Divorce finalized|Pet Passed Away|Job Lost|Job Terminated|Fired|Bittersweet News/i.test(notification.title)) return false;
  return notification.actionRequired || notification.type === 'warning' || /Approaching Retirement|Certification Expired|Moving Out|Last Year on a Friend|Final Year of School/i.test(notification.title);
}

const reminderTopics: Record<string, string> = {
  'automatic loan issued': 'loans',
  'loan created': 'loans',
  'money is running short': 'find a job',
  'housing change required': 'get housing',
  'transportation change required': 'get transportation',
  'cpr certification expired': 'get cpr certification',
  'approaching last years to have children': 'last chance to try for a child',
};

/** Current required actions come first, then saved notices newest first. */
export function consolidateReminders(reminders: { title: string; message: string }[]) {
  const seen = new Set<string>();
  return reminders.filter(({ title }) => {
    const normalized = title.trim().toLowerCase();
    const topic = reminderTopics[normalized] ?? normalized;
    if (seen.has(topic)) return false;
    seen.add(topic);
    return true;
  });
}
