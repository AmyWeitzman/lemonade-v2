import { useState } from 'react';
import { Box, Button, IconButton, Popover, Tooltip, Typography } from '@mui/material';
import GroupIcon from '@mui/icons-material/Group';
import CheckIcon from '@mui/icons-material/Check';
import { useQuery } from '@tanstack/react-query';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import api from '../../lib/api';

interface PlayerStatus {
  id: string;
  name: string;
  username?: string;
  yearComplete: boolean;
}

export default function PlayerYearStatus({ gameSessionId }: { gameSessionId: string }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { playerId, username: ownUsername } = useSelector((state: RootState) => state.auth);
  const open = !!anchor;
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['playerYearStatus', gameSessionId],
    queryFn: async () => (await api.get<{ players: PlayerStatus[] }>('/year/status', { params: { gameSessionId } })).data.players,
    enabled: open,
    staleTime: 0,
    refetchInterval: open ? 15_000 : false,
  });

  return <>
    <Tooltip title="Players and year status">
      <IconButton color="inherit" size="small" aria-label="Players and year status"
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'player-year-status' : undefined}
        onClick={(event) => setAnchor(event.currentTarget)}>
        <GroupIcon />
      </IconButton>
    </Tooltip>
    <Popover id="player-year-status" open={open} anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      slotProps={{ paper: { role: 'dialog', 'aria-label': 'Players and year status', sx: { p: 1.5, maxWidth: 'calc(100vw - 32px)', overflowX: 'auto' } } }}>
      {isPending && <Typography variant="body2" role="status">Loading players…</Typography>}
      {isError && <Button size="small" onClick={() => void refetch()}>Couldn’t load players. Retry</Button>}
      {data?.length === 0 && <Typography variant="body2">No players in this game.</Typography>}
      {!!data?.length && <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {data.map(({ id, name, username, yearComplete }) => <Box component="li" key={id}
          sx={{ display: 'flex', gap: 1, alignItems: 'center', py: 0.5, whiteSpace: 'nowrap' }}>
          <CheckIcon fontSize="small" titleAccess={yearComplete ? 'Expenses paid' : 'Expenses not paid'}
            sx={{ color: yearComplete ? 'success.main' : 'grey.600', flexShrink: 0 }} />
          <Typography variant="body2">{name} ({username?.trim() || (id === playerId ? ownUsername : null) || 'Player name unavailable'})</Typography>
        </Box>)}
      </Box>}
    </Popover>
  </>;
}
