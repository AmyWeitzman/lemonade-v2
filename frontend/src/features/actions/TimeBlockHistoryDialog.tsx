import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Skeleton, Tooltip, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import api from '../../lib/api';
import TimeCategoryChip from './TimeCategoryChip';
import { TIME_CATEGORIES, timeCategories, type TimeHistoryYear } from './timeAllocations';

const chartCategories = timeCategories.filter((category) => category !== 'unused');

export default function TimeBlockHistoryDialog({ open, onClose, playerId }: {
  open: boolean; onClose: () => void; playerId: string | null;
}) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['timeBlockHistory', playerId], enabled: open && !!playerId,
    queryFn: async () => (await api.get<{ history: TimeHistoryYear[] }>(`/players/${playerId}/time-block-history`)).data.history,
  });

  return <Dialog open={open} onClose={onClose} fullWidth maxWidth="md" aria-labelledby="time-block-history-title">
    <DialogTitle id="time-block-history-title">Time Block Usage Breakdown Over Time</DialogTitle>
    <DialogContent dividers>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Time blocks by game year, including this year’s allocations so far. Cart items are excluded.
      </Typography>
      {isLoading && <Skeleton variant="rounded" height={330} />}
      {isError && <Alert severity="error" action={<Button onClick={() => void refetch()}>Retry</Button>}>Couldn’t load time block history.</Alert>}
      {!!data?.length && <>
        <Box role="img" aria-label="Line graph of time blocks per category by game year" sx={{ height: 360, minWidth: 0 }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 12, right: 18, bottom: 6, left: 24 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="year" tickFormatter={(year) => `Year ${year}`} />
              <YAxis allowDecimals={false} width={48} label={{ value: 'Time blocks', angle: -90, position: 'left', offset: 8 }} />
              {chartCategories.map((key) => {
                 const { color, label } = TIME_CATEGORIES[key];
                 return <Line key={key} type="linear" dataKey={key} name={label} stroke={color} strokeWidth={2}
                   dot={({ cx, cy }: { cx?: number; cy?: number }) => {
                     if (typeof cx !== 'number' || typeof cy !== 'number') return <g />;
                     return <Tooltip title={label} placement="top" disableInteractive>
                       <circle cx={cx} cy={cy} r={5} fill={color} stroke={color} tabIndex={0} />
                     </Tooltip>;
                   }} activeDot={false} connectNulls={false} isAnimationActive={false} />;
              })}
            </LineChart>
          </ResponsiveContainer>
        </Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' }, justifyItems: 'center', gap: 1, mt: 1 }}>
          {chartCategories.map((key) => <TimeCategoryChip key={key} category={key} />)}
        </Box>
      </>}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
  </Dialog>;
}
