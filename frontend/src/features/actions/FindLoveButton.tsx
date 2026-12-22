import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Radio, RadioGroup, FormControlLabel, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { setPlayerStats } from '../auth/authSlice';
import api from '../../lib/api';

type Candidate = { index: number; age: number; salary?: number; money: number; educationLevel: string; initialCompatibilityScore: number };
const dollars = (amount: number) => `$${amount.toLocaleString()}`;

export default function FindLoveButton({ disabled }: { disabled: boolean }) {
  const gameSessionId = useSelector((state: RootState) => state.auth.gameSessionId);
  const client = useQueryClient();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const [minimumSalary, setMinimumSalary] = useState('');
  const [selected, setSelected] = useState('pass');
  const lookup = useMutation({
    mutationFn: async () => (await api.post<{ candidates: Candidate[]; ticket: string }>('/relationships/find-love/candidates', {
      gameSessionId, preferences: { minSalary: minimumSalary ? Number(minimumSalary) : undefined },
    })).data,
  });
  const checkout = useMutation({
    mutationFn: async () => (await api.post<{ selected: boolean; message?: string; newMoney?: number }>('/relationships/find-love/select', {
      gameSessionId, ticket: lookup.data?.ticket, candidateIndex: selected === 'pass' ? undefined : Number(selected),
    })).data,
    onSuccess: (result) => {
      if (result.newMoney !== undefined) dispatch(setPlayerStats({ money: result.newMoney }));
      for (const key of ['actions', 'recommendedActions', 'timeBlocks', 'cartValidation', 'financesExpenses', 'financesForecast']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  const error = (checkout.error ?? lookup.error) as { response?: { data?: { error?: string } } } | null;
  const busy = checkout.isPending || lookup.isPending;
  return <>
    <Button size="small" variant="contained" disabled={disabled} onClick={() => {
      lookup.reset(); checkout.reset(); setSelected('pass'); setOpen(true);
    }}>Open Dating App</Button>
    <Dialog open={open} onClose={() => !busy && setOpen(false)} fullWidth maxWidth="sm">
      <DialogTitle>Find Love</DialogTitle>
      <DialogContent><Stack spacing={2} sx={{ pt: 1 }}>
        {error && <Alert severity="error">{error.response?.data?.error ?? 'Could not complete Find Love.'}</Alert>}
        {checkout.isSuccess ? <Alert severity="success">{checkout.data.message ?? 'No match selected. You spent 2 blocks and earned 1 lemon.'}</Alert>
          : lookup.data ? <>
            <Typography>Choose a match to schedule a wedding next year (6 blocks), or pass (2 blocks).</Typography>
            <RadioGroup value={selected} onChange={(_, value) => setSelected(value)}>
              {lookup.data.candidates.map((candidate) => <FormControlLabel key={candidate.index} value={String(candidate.index)} control={<Radio />}
                label={`Age ${candidate.age} · ${candidate.educationLevel.replace(/_/g, ' ')} · ${dollars(candidate.salary ?? 0)}/year · ${dollars(candidate.money)} cash`} />)}
              <FormControlLabel value="pass" control={<Radio />} label="Pass on these matches" />
            </RadioGroup>
          </> : <TextField label="Preferred minimum salary (optional)" type="number" inputProps={{ min: 0 }} value={minimumSalary} onChange={(event) => setMinimumSalary(event.target.value)} />}
      </Stack></DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={() => setOpen(false)}>{checkout.isSuccess ? 'Done' : 'Cancel'}</Button>
        {!checkout.isSuccess && <Button variant="contained" disabled={busy || Number(minimumSalary) < 0}
          onClick={() => lookup.data ? checkout.mutate() : lookup.mutate()}>{lookup.data ? 'Confirm' : 'Find matches'}</Button>}
      </DialogActions>
    </Dialog>
  </>;
}
