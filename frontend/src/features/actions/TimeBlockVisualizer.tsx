import { Alert, Box, Skeleton, Stack, Tooltip, Typography } from '@mui/material';
import GameEmoji from '../../components/GameEmoji';
import { CATEGORY_ICONS } from './ActionCard';
import TimeCategoryChip from './TimeCategoryChip';
import { TIME_CATEGORIES, timeCategories, type TimeItem } from './timeAllocations';

function tooltipRows(items: TimeItem[]) {
  const rows = new Map<string, { label: string; blocks: number; cartBlocks: number; tags: Set<string> }>();
  for (const { label, blocks, inCart, actionTags } of items) {
    const row = rows.get(label) ?? { label, blocks: 0, cartBlocks: 0, tags: new Set<string>() };
    row.blocks += blocks;
    if (inCart) row.cartBlocks += blocks;
    for (const tag of actionTags ?? []) row.tags.add(tag.toLowerCase());
    rows.set(label, row);
  }
  return [...rows.values()];
}

export default function TimeBlockVisualizer({ items, overbooked = 0, loading }: {
  items: TimeItem[] | undefined; overbooked?: number; loading?: boolean;
}) {
  if (loading) return <Box><Skeleton variant="rounded" height={36} /><Skeleton width="55%" /></Box>;
  if (!items) return null;
  const requiredBlocks = items.reduce((sum, item) =>
    sum + (item.category === 'unused' && item.subgroup === 'Required' ? item.blocks : 0), 0);
  const requiredMarker = <Box component="span" aria-hidden="true" sx={{ color: '#000', fontWeight: 700 }}>*</Box>;
  const categories = timeCategories.map((category) => {
    const entries = items.filter((item) => item.category === category);
    return { category, entries, blocks: entries.reduce((sum, item) => sum + item.blocks, 0) };
  });

  return <Box>
    <Box aria-label="Time block breakdown" role="group" sx={{ display: 'flex', height: 38 }}>
      {categories.filter(({ blocks }) => blocks > 0).map(({ category, entries, blocks }) => {
        const { label, color, hue } = TIME_CATEGORIES[category];
        const showRequiredMarker = category === 'unused' && requiredBlocks > 0;
        const segment = <Box key={category} tabIndex={category === 'sleep' ? undefined : 0}
          aria-label={`${label}, ${blocks} time blocks${showRequiredMarker ? ', includes required actions' : ''}`} sx={{
            flex: `${blocks} 1 0`, minWidth: '2ch', display: 'grid', placeItems: 'center', position: 'relative', borderRadius: 1,
            color: '#101820', bgcolor: `hsl(${hue}, ${category === 'unused' ? 18 : 54}%, 81%)`,
            boxShadow: `inset 0 0 0 2px ${color}`, '&:focus-visible': { outline: '2px solid currentColor', outlineOffset: -4 },
          }}>
          <Typography sx={{ fontSize: blocks < 3 ? '0.75rem' : '0.875rem', fontWeight: 700 }}>{blocks}{showRequiredMarker && requiredMarker}</Typography>
        </Box>;
        if (category === 'sleep') return segment;
        return <Tooltip key={category} describeChild enterTouchDelay={0}
          slotProps={{ tooltip: { sx: { maxWidth: 'calc(100vw - 32px)', overflowX: 'auto', pointerEvents: 'auto', fontSize: '0.9375rem' } } }}
          title={<Box sx={{ whiteSpace: 'nowrap' }}>
            <Box component="strong"><Box component="span" sx={{ textDecoration: 'underline', textUnderlineOffset: '0.15em' }}>{label}</Box> ({blocks} TB)</Box>
            <Box component="ul" sx={{ my: 0.5, p: 0, listStyle: 'none', lineHeight: 1.6 }}>
              {category === 'unused' ? <>
                <li>Required Actions ({requiredBlocks} TB)</li>
                <li>Available For Other Actions ({blocks - requiredBlocks} TB)</li>
              </> : tooltipRows(entries).map(({ label: name, blocks: used, cartBlocks, tags }) => <li key={name}>
                {cartBlocks > 0 && <Box component="span" title={`${cartBlocks} TB in cart`} aria-label={`${cartBlocks} time blocks in cart`} sx={{ mr: 0.5 }}><GameEmoji emoji="🛒" sx={{ fontSize: '1.1rem' }} /></Box>}
                {name} ({cartBlocks === used ? `${used} TB in cart` : `${used - cartBlocks} TB${cartBlocks ? ` + ${cartBlocks} TB in cart` : ''}`}){[...tags].map((tag) => <Box key={tag} component="span" title={tag.replace(/-/g, ' ')}
                  aria-label={tag.replace(/-/g, ' ')} role="img" sx={{ ml: 0.5 }}><GameEmoji emoji={CATEGORY_ICONS[tag] ?? '🔹'} sx={{ fontSize: '1.1rem' }} /></Box>)}
              </li>)}
            </Box>
          </Box>}>
          {segment}
        </Tooltip>;
      })}
    </Box>
    <Stack direction="row" flexWrap="wrap" gap={1} sx={{ mt: 1.25, justifyContent: 'center' }}>
      {categories.map(({ category, blocks }) => category === 'unused' && requiredBlocks > 0 ? (
        <Stack key={category} direction="row" spacing={0.75} alignItems="center">
          <TimeCategoryChip category={category} filled={blocks > 0} />
          <Typography variant="body2">{requiredMarker} Includes required actions</Typography>
        </Stack>
      ) : <TimeCategoryChip key={category} category={category} filled={blocks > 0} />)}
    </Stack>
    {overbooked > 0 && <Alert severity="warning" sx={{ mt: 1 }}>Your schedule is over budget by {overbooked} time {overbooked === 1 ? 'block' : 'blocks'}.</Alert>}
  </Box>;
}
