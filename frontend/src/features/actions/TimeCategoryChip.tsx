import { Chip } from '@mui/material';
import GameEmoji from '../../components/GameEmoji';
import { TIME_CATEGORIES, type TimeCategory } from './timeAllocations';

export default function TimeCategoryChip({ category, filled = false }: { category: TimeCategory; filled?: boolean }) {
  const { color, emoji, label } = TIME_CATEGORIES[category];
  return <Chip size="small" variant={filled ? 'filled' : 'outlined'}
    label={<><GameEmoji emoji={emoji} sx={{ transform: 'translateY(-1px)' }} />{label}</>}
    sx={{ borderColor: color, color: filled ? '#fff' : color, bgcolor: filled ? color : undefined, fontWeight: 600,
      '& .MuiChip-label': { display: 'inline-flex', alignItems: 'center', gap: 0.5 } }} />;
}
