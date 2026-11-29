import { useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useDispatch } from 'react-redux';
import api from '../../lib/api';
import { setPlayerStats } from '../auth/authSlice';
import { financialCushionKey } from '../finances/useFinancialCushion';
import { setGameState } from './gameSlice';

interface Opportunity {
  id: string;
  cardName: string;
  playerName: string;
  goodReward: number;
  declinePenalty: number;
  options: { index: number; description: string; cost: number; timeBlocks: number; unavailableReason: string | null }[];
}

interface DeedStatus {
  year: number;
  completed: boolean;
  goodReward: number;
  options: string[];
  opportunities: Opportunity[];
}

type Choice = { year: number; option: string } | { cardId: string; accepted: boolean; optionIndex?: number };
interface Result {
  lemonsEarned?: number;
  lemonDelta?: number;
  newTotalLemonsEarned: number;
  money: number;
  pitcherLemons?: number;
  pitcherGoal?: number;
}

export const goodDeedsKey = (gameSessionId: string | null) => ['goodDeeds', gameSessionId] as const;
const lemons = (count: number) => `${count} ${count === 1 ? 'lemon' : 'lemons'}`;

export default function GoodDeeds({ gameSessionId, playerId }: { gameSessionId: string; playerId: string }) {
  const dispatch = useDispatch();
  const client = useQueryClient();
  const [deferred, setDeferred] = useState<string[]>([]);
  const [toast, setToast] = useState<{ message: string; severity: 'success' | 'info' | 'error' } | null>(null);
  const status = useQuery({
    queryKey: [...goodDeedsKey(gameSessionId), playerId],
    queryFn: async () => (await api.get<DeedStatus>('/cards/good-deed/options', { params: { gameSessionId } })).data,
    refetchInterval: 30_000,
  });
  const data = status.data;
  const opportunities = data?.opportunities ?? [];
  const active = opportunities.find((item) => !deferred.includes(item.id));

  const choose = useMutation({
    mutationFn: async (choice: Choice) => {
      if ('cardId' in choice) {
        const { cardId, ...response } = choice;
        return (await api.post<Result>(`/cards/${cardId}/respond`, { ...response, gameSessionId })).data;
      }
      return (await api.post<Result>('/cards/good-deed/select', { ...choice, gameSessionId })).data;
    },
    onSuccess: (result, choice) => {
      // Hide the resolved choice immediately while the server refreshes the next reward.
      client.setQueryData<DeedStatus>([...goodDeedsKey(gameSessionId), playerId], (prev) => prev && (
        'cardId' in choice ? { ...prev, opportunities: prev.opportunities.filter((deed) => deed.id !== choice.cardId) }
          : { ...prev, completed: true }
      ));
      dispatch(setPlayerStats({ money: result.money, lemons: result.newTotalLemonsEarned }));
      if (result.pitcherLemons !== undefined) dispatch(setGameState({ pitcherLemons: result.pitcherLemons, pitcherGoal: result.pitcherGoal }));
      const delta = result.lemonsEarned ?? result.lemonDelta ?? 0;
      setToast(delta > 0 ? { message: `Good deed complete! You earned ${lemons(delta)}.`, severity: 'success' }
        : { message: delta < 0 ? `Deed declined. You lost ${lemons(-delta)}.` : 'Deed declined. You had no lemons to lose.', severity: 'info' });
      for (const key of [['playerLiveStats', playerId], ['finances', playerId], ['timeBlocks', playerId], ['cartValidation'],
        ['pitcher', gameSessionId], financialCushionKey(playerId)]) {
        void client.invalidateQueries({ queryKey: key });
      }
    },
    onError: (error) => setToast({ message: isAxiosError<{ error?: string }>(error) ? error.response?.data.error ?? 'Could not save your deed.' : 'Could not save your deed.', severity: 'error' }),
    onSettled: () => client.invalidateQueries({ queryKey: goodDeedsKey(gameSessionId) }),
  });

  return (
    <>
      {data && (data.options.length > 0 || opportunities.length > 0) && (
        <Box sx={{ px: { xs: 2, md: 3 }, pt: 1 }}>
          <Alert severity="info" sx={{ '& .MuiAlert-message': { width: '100%' } }}>
            <Stack spacing={0.5}>
              {data.options.length > 0 && (data.completed
                ? <Typography variant="body2">Year {data.year} good deed completed.</Typography>
                : <>
                    <Typography variant="body2" fontWeight={700}>Year {data.year} good deeds — choose one to earn {lemons(data.goodReward)}</Typography>
                    <Stack direction="row" gap={0.75} flexWrap="wrap">
                      {data.options.map((option) => <Button key={option} size="small" variant="outlined" disabled={choose.isPending}
                        onClick={() => choose.mutate({ year: data.year, option })}>{option}</Button>)}
                    </Stack>
                  </>)}
              {opportunities.length > 0 && !active && (
                <Button size="small" onClick={() => setDeferred([])} sx={{ alignSelf: 'flex-start' }}>Review pending card deeds ({opportunities.length})</Button>
              )}
            </Stack>
          </Alert>
        </Box>
      )}
      {active && (
        <Dialog open fullWidth maxWidth="xs" onClose={() => { if (!choose.isPending) setDeferred([...deferred, active.id]); }} aria-labelledby="card-deed-title">
          <DialogTitle id="card-deed-title">Good deed opportunity</DialogTitle>
          <DialogContent>
            <Typography gutterBottom>{active.playerName} drew <strong>{active.cardName}</strong>. Choose a deed to earn {lemons(active.goodReward)}, or decline and lose up to {lemons(active.declinePenalty)}.</Typography>
            <Stack spacing={1} sx={{ mt: 2 }}>
              {active.options.map((option) => (
                <Box key={option.index}>
                  <Button fullWidth variant="outlined" disabled={choose.isPending || !!option.unavailableReason}
                    sx={{ justifyContent: 'flex-start', textAlign: 'left' }}
                    onClick={() => choose.mutate({ cardId: active.id, accepted: true, optionIndex: option.index })}>
                    {option.description}{option.cost > 0 ? ` ($${option.cost.toLocaleString()})` : ''}
                    {option.timeBlocks > 0 ? ` · ${option.timeBlocks} time ${option.timeBlocks === 1 ? 'block' : 'blocks'}` : ''}
                  </Button>
                  {option.unavailableReason && <Typography variant="caption" color="text.secondary">{option.unavailableReason}</Typography>}
                </Box>
              ))}
              {!active.options.length && <Typography variant="body2">No deed options are currently available.</Typography>}
              {toast?.severity === 'error' && <Alert severity="error">{toast.message}</Alert>}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button disabled={choose.isPending} onClick={() => setDeferred([...deferred, active.id])}>Decide later</Button>
            <Button color="error" disabled={choose.isPending} onClick={() => choose.mutate({ cardId: active.id, accepted: false })}>Decline</Button>
          </DialogActions>
        </Dialog>
      )}
      <Snackbar open={!!toast && (!active || toast.severity !== 'error')} autoHideDuration={5000} onClose={() => setToast(null)}>
        <Alert severity={toast?.severity} onClose={() => setToast(null)}>{toast?.message}</Alert>
      </Snackbar>
    </>
  );
}
