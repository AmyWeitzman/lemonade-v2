import { useState } from 'react';
import { Box, Slider, Stack, Typography } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../../lib/api';
import { financialCushionKey, useFinancialCushion } from '../finances/useFinancialCushion';

const levels = ['Risky', 'Somewhat risky', 'Balanced', 'Somewhat cautious', 'Cautious'];
const marks = levels.map((label, index) => ({ value: index + 1, label: index % 2 === 0 ? label : undefined }));

export default function FinancialCushionTip({ playerId, gameSessionId }: { playerId: string; gameSessionId: string }) {
  const queryClient = useQueryClient();
  const cushion = useFinancialCushion(playerId);
  const [draft, setDraft] = useState<number>();
  const save = useMutation({
    mutationFn: (level: number) => api.patch(`/players/${playerId}/financial-cushion`, { level }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: financialCushionKey(playerId) }),
        queryClient.invalidateQueries({ queryKey: ['recommendedActions', gameSessionId] }),
      ]);
    },
    onSettled: () => setDraft(undefined),
  });

  return (
    <Stack spacing={0.75}>
      <Typography variant="body2" fontWeight={700} color="primary.main">💰 Financial Cushion</Typography>
      <Typography variant="body2" color="text.secondary">
        Your financial cushion is a projection of your remaining money at the end of next year given your remaining money at the end of this year and your income and expenses for next year. Projections only include mandatory expenses, such as rent and groceries, and leave out spending on actions.
      </Typography>
      <Typography variant="body2" color="text.secondary">
        A cushion is helpful in case of unexpected expenses or a job loss. You can choose your target cushion level:
      </Typography>
      <Box sx={{ width: '100%', maxWidth: 350, px: 3 }}>
        <Slider
          aria-label="Target cushion level"
          getAriaValueText={(value) => levels[value - 1]}
          min={1}
          max={5}
          step={1}
          marks={marks}
          track={false}
          value={draft ?? cushion.data?.level ?? 3}
          disabled={!cushion.data || save.isPending}
          onChange={(_, value) => setDraft(value as number)}
          onChangeCommitted={(_, value) => {
            const level = value as number;
            if (level === cushion.data?.level) setDraft(undefined);
            else save.mutate(level);
          }}
        />
      </Box>
      {save.isError && <Typography variant="body2" color="error.main" role="alert">Couldn’t save your cushion level. Try adjusting it again.</Typography>}
      {cushion.isError && !cushion.data && <Typography variant="body2" color="error.main">Couldn’t load your cushion level.</Typography>}
      <Typography variant="body2" color="text.secondary">
        If your projection falls below your target, you’ll see <b>Explore Financial Solutions</b> in Recommended Actions. It can point you to ways to earn more or cut expenses. You can adjust your target throughout the game.
      </Typography>
    </Stack>
  );
}
