import type { CartItem } from './actionsSlice';

export const TIME_CATEGORIES = {
  sleep: { label: 'Sleep', emoji: '😴', color: '#4557a3', hue: 229 },
  work: { label: 'Work', emoji: '💼', color: '#007780', hue: 185 },
  school: { label: 'School', emoji: '🎓', color: '#7544ac', hue: 271 },
  family: { label: 'Family', emoji: '👪', color: '#a83570', hue: 329 },
  homeAuto: { label: 'Home & Auto', emoji: '🏠', color: '#9b5218', hue: 27 },
  activities: { label: 'Activities', emoji: '🎨', color: '#307136', hue: 123 },
  emergency: { label: 'Emergency', emoji: '🚨', color: '#b93029', hue: 4 },
  goodDeeds: { label: 'Good Deeds', emoji: '🤝', color: '#926800', hue: 44 },
  unused: { label: 'Unused', emoji: '⬜', color: '#667585', hue: 211 },
} as const;

export type TimeCategory = keyof typeof TIME_CATEGORIES;
export const timeCategories = Object.keys(TIME_CATEGORIES) as TimeCategory[];
export type TimeBucket = { category: TimeCategory; subgroup: string };
export type TimeItem = TimeBucket & { label: string; blocks: number; inCart?: boolean; actionTags?: string[] };
export type TimeHistoryYear = Record<TimeCategory, number | null> & { year: number; partial: boolean };

export function planTime(total: number, committed: TimeItem[], cart: CartItem[], buckets: Record<string, TimeBucket>,
  required: { actionName: string; blocks: number }[], movingBlocks = 0) {
  const items = committed.map((item) => ({ ...item }));
  // Paid and unpaid leave in the cart borrow from jobs, not from free time.
  // Completed leave has already been removed from scheduled work by the API.
  let leave = cart.reduce((sum, item) => sum + item.ptoBlocks + (item.unpaidBlocks ?? 0), 0);
  for (const item of items) {
    if (item.category !== 'work' || !['Full-time jobs', 'Part-time jobs'].includes(item.subgroup)) continue;
    const used = Math.min(leave, item.blocks);
    item.blocks -= used;
    leave -= used;
  }
  for (const item of cart) {
    const blocks = item.timeBlocks + item.ptoBlocks + (item.unpaidBlocks ?? 0) + (item.schoolBreakBlocks ?? 0);
    if (blocks <= 0) continue;
    const bucket = buckets[item.actionId] ?? { category: 'activities', subgroup: 'Other' };
    items.push({ ...bucket, label: item.actionName, blocks, inCart: true, actionTags: item.category });
  }
  if (movingBlocks && !items.some((item) => item.category === 'homeAuto' && item.subgroup === 'Moving')) {
    items.push({ category: 'homeAuto', subgroup: 'Moving', label: 'Moving onto a friend’s couch', blocks: movingBlocks, inCart: true });
  }
  const balance = total - items.reduce((sum, item) => sum + item.blocks, 0);
  let free = Math.max(0, balance);
  for (const action of required) {
    if (cart.some(({ actionName }) => actionName === action.actionName)) continue;
    const blocks = Math.min(free, action.blocks);
    items.push({ category: 'unused', subgroup: 'Required', label: action.actionName, blocks });
    free -= blocks;
  }
  items.push({ category: 'unused', subgroup: 'Free', label: 'Available for other actions', blocks: free });
  return { items: items.filter(({ blocks }) => blocks > 0), overbooked: Math.max(0, -balance) };
}
