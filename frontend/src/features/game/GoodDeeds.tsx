import { useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar, Stack, TextField, MenuItem, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { useDispatch } from 'react-redux';
import api from '../../lib/api';
import { formatCost } from '../../lib/money';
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
  walkthrough?: Walkthrough | null;
  opportunities: Opportunity[];
  actionReminders: (Notice & { actionRequired: boolean })[];
}

interface Notice { title: string; message: string }
interface Walkthrough {
  name: string; age: number; deedChosen: boolean; savedChoice: string | null; options: string[];
  goodMultiplier: number; badMultiplier: number; reward: number; loss: number;
  announcements: Notice[]; reminders: Notice[];
  cards: { name: string; description: string; consequences: string[] }[];
}

type Choice = { year: number; option: string | null } | { cardId: string; accepted: boolean; optionIndex?: number };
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

export function useGoodDeedStatus(gameSessionId: string | null, playerId: string | null) {
  return useQuery({
    queryKey: [...goodDeedsKey(gameSessionId), playerId],
    queryFn: async () => (await api.get<DeedStatus>('/cards/good-deed/options', { params: { gameSessionId } })).data,
    enabled: !!gameSessionId && !!playerId,
    staleTime: 5000,
    refetchInterval: 30_000,
  });
}

export default function GoodDeeds({ gameSessionId, playerId }: { gameSessionId: string; playerId: string }) {
  const dispatch = useDispatch();
  const client = useQueryClient();
  const [deferred, setDeferred] = useState<string[]>([]);
  const [toast, setToast] = useState<{ message: string; severity: 'success' | 'info' | 'error' } | null>(null);
  const status = useGoodDeedStatus(gameSessionId, playerId);
  const data = status.data;
  const opportunities = data?.opportunities ?? [];
  const active = !data?.walkthrough ? opportunities.find((item) => !deferred.includes(item.id)) : undefined;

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
          : prev.walkthrough && prev.year === choice.year ? { ...prev, walkthrough: {
            ...prev.walkthrough, deedChosen: true, savedChoice: choice.option ?? 'None',
          } } : prev
      ));
      dispatch(setPlayerStats({ money: result.money, lemons: result.newTotalLemonsEarned }));
      if (result.pitcherLemons !== undefined) dispatch(setGameState({ pitcherLemons: result.pitcherLemons, pitcherGoal: result.pitcherGoal }));
      const delta = result.lemonsEarned ?? result.lemonDelta ?? 0;
      if ('cardId' in choice) setToast(delta > 0 ? { message: `Good deed complete! You earned ${lemons(delta)}.`, severity: 'success' }
        : { message: delta < 0 ? `Deed declined. You lost ${lemons(-delta)}.` : 'Deed declined. You had no lemons to lose.', severity: 'info' });
      for (const key of [['playerLiveStats', playerId], ['finances', playerId], ['timeBlocks', playerId], ['timeBlockHistory', playerId], ['cartValidation'],
        ['pitcher', gameSessionId], financialCushionKey(playerId)]) {
        void client.invalidateQueries({ queryKey: key });
      }
    },
    onError: (error, choice) => {
      if ('cardId' in choice) setToast({ message: isAxiosError<{ error?: string }>(error) ? error.response?.data.error ?? 'Could not save your deed.' : 'Could not save your deed.', severity: 'error' });
    },
    onSettled: () => client.invalidateQueries({ queryKey: goodDeedsKey(gameSessionId) }),
  });

  return (
    <>
      {!data?.walkthrough && opportunities.length > 0 && !active && (
        <Button size="small" onClick={() => setDeferred([])} sx={{ mx: 2 }}>Review pending card deeds ({opportunities.length})</Button>
      )}
      {data?.walkthrough && <OpeningDialog key={data.year} walkthrough={data.walkthrough} year={data.year} gameSessionId={gameSessionId}
        saveDeed={(option) => choose.mutateAsync({ year: data.year, option })} />}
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
                     {option.description}{option.cost > 0 ? ` (${formatCost(option.cost)})` : ''}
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

const openingTitles = ['Happy birthday!', 'Life announcements', 'Choose a good deed', 'Random life events', 'Reminders'];

function NoticeList({ notices, empty }: { notices: Notice[]; empty: string }) {
  if (!notices.length) return <Typography>{empty}</Typography>;
  return <Stack component="ul" spacing={1.5} sx={{ pl: 2.5, m: 0 }}>
    {notices.map(({ title, message }, index) => <Box component="li" key={`${title}:${index}`}>
      <Typography fontWeight={700}>{title}</Typography>
      <Typography variant="body2">{message}</Typography>
    </Box>)}
  </Stack>;
}

function OpeningDialog({ walkthrough, year, gameSessionId, saveDeed }: {
  walkthrough: Walkthrough; year: number; gameSessionId: string; saveDeed: (option: string | null) => Promise<Result>;
}) {
  const [page, setPage] = useState(0);
  const [choice, setChoice] = useState('');
  const client = useQueryClient();
  const next = useMutation({ mutationFn: async (pageSnapshot: Walkthrough) => {
    if (page === 2 && !pageSnapshot.deedChosen) {
      await saveDeed(choice === 'none' ? null : choice);
    } else if (page === 4) {
      await api.post('/cards/good-deed/finish-opening', { gameSessionId, year });
      await client.invalidateQueries({ queryKey: goodDeedsKey(gameSessionId) });
    }
  }, onSuccess: () => setPage((value) => Math.min(value + 1, 4)) });
  // The save updates the query cache before this mutation advances the page.
  // Keep the original deed form visible until the transition succeeds.
  const deedPage = next.isPending ? next.variables ?? walkthrough : walkthrough;
  return <Dialog open fullWidth maxWidth="sm" disableEscapeKeyDown aria-labelledby="opening-title">
    <DialogTitle id="opening-title">{openingTitles[page]}</DialogTitle>
    <DialogContent dividers>
      {page === 0 && <Typography>Happy birthday, {walkthrough.name}! You’re now {walkthrough.age} years old. 🎉</Typography>}
      {page === 1 && <NoticeList notices={walkthrough.announcements} empty="No life announcements right now." />}
      {page === 2 && (deedPage.deedChosen ? <Typography>You’ve already made your choice{deedPage.savedChoice ? `: ${deedPage.savedChoice}` : ''}.</Typography> : <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">Every five good deeds increases your good-deed multiplier by one. Every five bad deeds increases your bad-deed multiplier by one.</Typography>
        <Typography>You can choose one good deed to earn <strong>{lemons(deedPage.reward)}</strong> (2 lemons × your good-deed multiplier of {deedPage.goodMultiplier}).</Typography>
        <Typography>If you choose <strong>None</strong>, you will lose 1 lemon × your bad-deed multiplier of {deedPage.badMultiplier}.</Typography>
        <TextField select label="Good deed" value={choice} onChange={(event) => setChoice(event.target.value)} disabled={next.isPending} fullWidth
          sx={choice === 'none' ? { '& .MuiSelect-select': { color: 'error.main' } } : undefined}>
          <MenuItem value="" disabled>Select a deed or None</MenuItem>
          {deedPage.options.map((option) => <MenuItem key={option} value={option}>{option}</MenuItem>)}
          <MenuItem value="none" sx={{ color: 'error.main' }}>None — {deedPage.loss ? `lose ${lemons(deedPage.loss)}` : 'no lemons to lose'}</MenuItem>
        </TextField>
      </Stack>)}
      {page === 3 && <NoticeList notices={walkthrough.cards.map((card) => ({ title: card.name,
        message: [card.description !== card.name ? card.description : '', ...card.consequences].filter(Boolean).join(' ') }))} empty="No random life events were recorded." />}
      {page === 4 && <NoticeList notices={walkthrough.reminders} empty="No reminders right now." />}
      {next.isError && <Alert severity="error" sx={{ mt: 2 }}>{isAxiosError<{ error?: string }>(next.error) ? next.error.response?.data.error ?? 'Could not continue. Please try again.' : 'Could not continue. Please try again.'}</Alert>}
    </DialogContent>
    <DialogActions>
      {page > 0 && <Button disabled={next.isPending} onClick={() => { next.reset(); setPage(page - 1); }}>Back</Button>}
      <Button variant="contained" disabled={next.isPending || (page === 2 && !deedPage.deedChosen && !choice)} onClick={() => next.mutate(walkthrough)}>{page === 4 ? 'Done' : page === 2 ? 'Continue' : 'Next'}</Button>
    </DialogActions>
  </Dialog>;
}
