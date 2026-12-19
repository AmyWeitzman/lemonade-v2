/**
 * GameEventsListener — an always-mounted socket listener for game-wide events
 * that must update the UI no matter which page the player is on. Currently
 * handles `yearStarted` (the shared year clock advancing once every player has
 * finished paying expenses).
 */
import { useEffect } from 'react';
import { io } from 'socket.io-client';
import { useDispatch, useSelector } from 'react-redux';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RootState } from '../../store';
import { setGameState } from './gameSlice';
import { clearCart } from '../actions/actionsSlice';
import { goodDeedsKey } from './GoodDeeds';
import api from '../../lib/api';
import { clearNotifications, setNotifications, type Notification } from '../notifications/notificationsSlice';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL ?? 'http://localhost:3001';

interface YearStartedPayload {
  year: number;
  gameSessionId: string;
  playerAges: Record<string, number>;
}

export default function GameEventsListener() {
  const dispatch = useDispatch();
  const queryClient = useQueryClient();
  const { token, gameSessionId, playerId } = useSelector((s: RootState) => s.auth);
  const { data: notices } = useQuery({
    queryKey: ['notifications', playerId],
    queryFn: async () => (await api.get<{ notifications: Notification[] }>(`/notifications/${playerId}`)).data.notifications,
    enabled: !!token && !!playerId,
  });

  useEffect(() => {
    if (notices) dispatch(setNotifications(notices));
    return () => { dispatch(clearNotifications()); };
  }, [notices, playerId, dispatch]);

  useEffect(() => {
    if (!token || !gameSessionId) return;

    const socket = io(SOCKET_URL, { auth: { token } });
    const refreshGoodDeeds = () => { void queryClient.invalidateQueries({ queryKey: goodDeedsKey(gameSessionId) }); };
    const refreshPlayerStatus = () => { void queryClient.invalidateQueries({ queryKey: ['playerYearStatus', gameSessionId] }); };
    socket.on('connect', () => {
      socket.emit('joinGame', { gameSessionId });
      refreshGoodDeeds();
      refreshPlayerStatus();
      void queryClient.invalidateQueries({ queryKey: ['notifications', playerId] });
    });
    socket.on('notification', (notification: Notification) => {
      if (notification.playerId === playerId) void queryClient.invalidateQueries({ queryKey: ['notifications', playerId] });
    });
    socket.on('goodDeedOpportunity', refreshGoodDeeds);
    const onLemonsChanged = ({ totalLemons, pitcherGoal }: { totalLemons: number; pitcherGoal: number }) => {
      dispatch(setGameState({ pitcherLemons: totalLemons, pitcherGoal }));
      void queryClient.invalidateQueries({ queryKey: ['pitcher', gameSessionId] });
    };
    socket.on('lemonAdded', onLemonsChanged);
    socket.on('lemonRemoved', onLemonsChanged);
    socket.on('playerJoined', refreshPlayerStatus);
    socket.on('playerLeft', refreshPlayerStatus);
    socket.on('playerStateChanged', ({ playerId: changed, changes }: { playerId: string; changes: object }) => {
      if (changed === playerId) refreshGoodDeeds();
      if ('yearComplete' in changes) refreshPlayerStatus();
    });

    const onYearStarted = (payload: YearStartedPayload) => {
      dispatch(setGameState({ currentYear: payload.year }));
      dispatch(clearCart());
      queryClient.invalidateQueries();
    };

    socket.on('yearStarted', onYearStarted);
    return () => {
      socket.off('yearStarted', onYearStarted);
      socket.disconnect();
    };
  }, [token, gameSessionId, playerId, dispatch, queryClient]);

  return null;
}
