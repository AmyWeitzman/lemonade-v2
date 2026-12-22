/**
 * ActionsPage — "Squeeze the Day"
 *
 * Full action catalog with search, filters, time block visualizer,
 * cart system, and checkout results modal.
 *
 * Requirements: Req 8, Req 22
 */
import { useState, useCallback, useEffect, useRef, memo, type ReactNode } from 'react';
import {
  Box, Typography, TextField, InputAdornment, Grid, Stack,
  Fab, Badge, Alert, Skeleton, Chip, Tooltip, FormControl,
  InputLabel, Select, MenuItem, Divider, CircularProgress, IconButton,
  Collapse, Paper, Button, useMediaQuery, useTheme,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import ShoppingCartIcon from '@mui/icons-material/ShoppingCart';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import InsightsIcon from '@mui/icons-material/Insights';
import { useDispatch, useSelector } from 'react-redux';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { RootState } from '../store';
import {
  addToCart, removeFromCart, clearCart, toggleFavorite,
  setFilters, resetFilters, setCartDrawerOpen,
  updateCartItem, setCartItemQuantity,
  type CartItem,
} from '../features/actions/actionsSlice';
import { setPlayerStats } from '../features/auth/authSlice';
import { setGameState } from '../features/game/gameSlice';
import ActionCard from '../features/actions/ActionCard';
import ActionFilters from '../features/actions/ActionFilters';
import TimeBlockVisualizer from '../features/actions/TimeBlockVisualizer';
import TimeBlockHistoryDialog from '../features/actions/TimeBlockHistoryDialog';
import { planTime, type TimeBucket, type TimeItem } from '../features/actions/timeAllocations';
import ActionGuidance, { type GuidanceItem } from '../features/actions/ActionGuidance';
import FinancialCushionTip from '../features/actions/FinancialCushionTip';
import { financialCushionKey } from '../features/finances/useFinancialCushion';
import CartDrawer from '../features/actions/CartDrawer';
import CheckoutResultModal from '../features/actions/CheckoutResultModal';
import type { CheckoutSelection } from '../features/actions/ActionCard';
import type { ActionItem, TimeBlockBreakdown, CheckoutResult, PTOInfo } from '../features/actions/types';
import api from '../lib/api';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildQueryParams(
  filters: RootState['actions']['filters'],
  gameSessionId: string,
): Record<string, string> {
  const params: Record<string, string> = { gameSessionId };
  if (filters.category) params.category = filters.category;
  if (filters.healthImpact) params.healthImpact = filters.healthImpact;
  if (filters.stressImpact) params.stressImpact = filters.stressImpact;
  if (filters.maxCost !== null) params.maxCost = String(filters.maxCost);
  if (filters.maxTimeBlocks !== null) params.maxTimeBlocks = String(filters.maxTimeBlocks);
  if (filters.eligibleOnly) params.eligibleOnly = 'true';
  if (filters.goodDeed) params.goodDeed = 'true';
  if (filters.seniorDiscount) params.seniorDiscount = 'true';
  if (filters.ptoRequired) params.ptoRequired = 'true';
  if (filters.sort) params.sort = filters.sort;
  return params;
}

const SORT_OPTIONS = [
  { value: '', label: 'Default' },
  { value: 'lemons_per_tb', label: '🍋 Lemons / Time Block' },
  { value: 'lemons_per_dollar', label: '🍋 Lemons / Dollar' },
  { value: 'cost_per_tb', label: '💰 Cost / Time Block' },
  { value: 'min_cost', label: '💰 Lowest Cost' },
];

// ─── Debounced Search Input (isolated to prevent parent re-renders) ───────────

const DebouncedSearchInput = memo(function DebouncedSearchInput({
  initialValue,
  onSearch,
}: {
  initialValue: string;
  onSearch: (value: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [searching, setSearching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setValue(v);
    setSearching(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      onSearch(v);
      setSearching(false);
    }, 400);
  };

  const handleClear = () => {
    setValue('');
    setSearching(false);
    if (timer.current) clearTimeout(timer.current);
    onSearch('');
  };

  return (
    <TextField
      fullWidth
      size="small"
      placeholder="Search actions…"
      value={value}
      onChange={handleChange}
      InputProps={{
        startAdornment: (
          <InputAdornment position="start">
            <SearchIcon fontSize="small" />
          </InputAdornment>
        ),
        endAdornment: (
          <InputAdornment position="end">
            {searching && <CircularProgress size={16} sx={{ mr: 0.5 }} />}
            {value && (
              <Tooltip title="Clear search">
                <IconButton size="small" onClick={handleClear} aria-label="Clear search" edge="end">
                  <ClearIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </InputAdornment>
        ),
      }}
      sx={{ mb: 2, bgcolor: 'rgba(255,255,255,0.6)', borderRadius: 1, '& .MuiOutlinedInput-root': { borderRadius: 1 } }}
      aria-label="Search actions"
    />
  );
});

// ─── Component ────────────────────────────────────────────────────────────────

function MasonryActionGrid({
  actions,
  renderAction,
}: {
  actions: ActionItem[];
  renderAction: (action: ActionItem) => ReactNode;
}) {
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));
  const isTablet = useMediaQuery(theme.breakpoints.between('sm', 'md'));
  const columnCount = isDesktop ? 3 : isTablet ? 2 : 1;
  const columns: ActionItem[][] = Array.from({ length: columnCount }, () => []);

  actions.forEach((action, index) => {
    columns[index % columnCount].push(action);
  });

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
        gap: 2,
        alignItems: 'start',
      }}
    >
      {columns.map((column, columnIndex) => (
        <Stack spacing={2} key={`column-${columnCount}-${columnIndex}`}>
          {column.map((action) => (
            <Box key={action.id}>{renderAction(action)}</Box>
          ))}
        </Stack>
      ))}
    </Box>
  );
}

export default function ActionsPage() {
  const dispatch = useDispatch();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const { userId, playerId, gameSessionId, money, health, stress } = useSelector((s: RootState) => s.auth);
  const { cart, favorites, filters, cartDrawerOpen } = useSelector((s: RootState) => s.actions);

  const [checkoutResult, setCheckoutResult] = useState<CheckoutResult | null>(null);
  const [resultModalOpen, setResultModalOpen] = useState(false);
  const availableAdoptions = useQuery({
    queryKey: ['availableAdoptions', gameSessionId], enabled: !!gameSessionId,
    queryFn: async () => (await api.get<{ applications: { id: string }[] }>('/relationships/adopt/available', { params: { gameSessionId } })).data.applications,
  });
  const acceptAdoption = useMutation({
    mutationFn: async (applicationId: string) => (await api.post<{ message: string }>('/relationships/adopt/accept', { gameSessionId, applicationId })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['availableAdoptions', gameSessionId] }),
  });
  const [tipsOverride, setTipsOverride] = useState<{ key: string; open: boolean }>();
  const tipsKey = `lemonade:actions:tips-dismissed:${userId ?? playerId ?? 'guest'}`;
  const tipsOpen = tipsOverride?.key === tipsKey ? tipsOverride.open : localStorage.getItem(tipsKey) !== 'true';
  const [guidanceId, setGuidanceId] = useState<string | null>(null);
  const [searchReset, setSearchReset] = useState(0);

  useEffect(() => {
    const search = searchParams.get('search');
    if (search === null) return;
    setGuidanceId(null);
    dispatch(resetFilters());
    dispatch(setFilters({ search }));
    setSearchReset((value) => value + 1);
    const next = new URLSearchParams(searchParams);
    next.delete('search');
    setSearchParams(next, { replace: true });
  }, [dispatch, searchParams, setSearchParams]);

  const toggleTips = () => {
    setTipsOverride({ key: tipsKey, open: !tipsOpen });
    if (tipsOpen) localStorage.setItem(tipsKey, 'true');
  };

  const clearFilters = () => {
    setGuidanceId(null);
    dispatch(resetFilters());
    setSearchReset((value) => value + 1);
  };

  const selectGuidance = (item: GuidanceItem) => {
    clearFilters();
    if (guidanceId !== item.id) {
      setGuidanceId(item.id);
    }
  };

  // Search callback — only triggers API refetch, doesn't cause parent re-render
  const handleSearch = useCallback((value: string) => {
    dispatch(setFilters({ search: value }));
  }, [dispatch]);

  // ── Time blocks ────────────────────────────────────────────────────────────
  const [historyOpen, setHistoryOpen] = useState(false);
  const { data: tbData, isLoading: tbLoading, isError: tbError } = useQuery({
    queryKey: ['timeBlocks', playerId],
    queryFn: async () => {
      const { data } = await api.get(`/players/${playerId}/time-blocks`);
      return data as {
        breakdown: TimeBlockBreakdown;
        availableActivityBlocks: number;
        actionTime: { activityBlocks: number; schoolBreakBlocks: number; unpaidBlocks: number; mentalHealthLeaveBlocks: number; ptoBlocks: number; usedActivity: number; usedBreak: number; paidUsed: number; unpaidUsed: number };
        requiredActions?: Array<{ actionName: string; blocks: number; reason: string }>;
        reservedBlocks?: number;
        allocations: TimeItem[];
        cartBuckets: Record<string, TimeBucket>;
      } & PTOInfo;
    },
    enabled: !!playerId,
    refetchOnMount: 'always',
  });

  const recommendations = useQuery({
    queryKey: ['recommendedActions', gameSessionId],
    queryFn: async () => (await api.get<{ recommendations: GuidanceItem[] }>('/actions/recommended', { params: { gameSessionId } })).data.recommendations,
    enabled: !!gameSessionId,
  });

  // Required actions come from the same budget API used by the cart and the time tracker.
  const requiredActions = tbData?.requiredActions ?? [];
  const requiredGuidance = requiredActions.map(({ actionName, reason }): GuidanceItem => ({
    id: `required:${actionName}`, label: actionName, reason, actionNames: [actionName],
  }));
  const requiredNames = new Set(requiredActions.map((action) => action.actionName));
  const recommendedGuidance = (recommendations.data ?? []).flatMap((item) => {
    const actionNames = item.actionNames?.filter((name) => !requiredNames.has(name) && name !== 'Relax') ?? [];
    return actionNames.length || item.to ? [{ ...item, actionNames }] : [];
  });
  const relaxTip: GuidanceItem = { id: 'relax-tip', label: 'Relax', reason: '', actionNames: ['Relax'] };
  const selectedGuidance = [...requiredGuidance, ...recommendedGuidance, relaxTip].find((item) => item.id === guidanceId);
  const isRequiredGuidance = selectedGuidance?.id.startsWith('required:');
  const guidedNames = selectedGuidance && new Set(selectedGuidance.actionNames.map((name) => name.trim().toLowerCase()));

  // ── Actions catalog ────────────────────────────────────────────────────────
  // Guidance already supplies a vetted set of names. Fetch the catalog without
  // the default eligibility gate so a separate, stale catalog response cannot
  // hide the very cards the player selected (the card still shows eligibility).
  const queryParams = gameSessionId ? buildQueryParams(selectedGuidance ? { ...filters, eligibleOnly: false } : filters, gameSessionId) : null;

  const { data: actionsData, isLoading: actionsLoading, isFetching: actionsFetching, isError } = useQuery({
    queryKey: ['actions', queryParams],
    queryFn: async () => {
      const { data } = await api.get('/actions', { params: queryParams });
      return data as { actions: ActionItem[] };
    },
    enabled: !!gameSessionId,
    staleTime: 15_000,
  });

  // Apply client-side search + favorites filter
  const searchTerm = filters.search.trim().toLowerCase();
  const allActions = actionsData?.actions ?? [];
  const searchedActions = searchTerm
    ? allActions.filter((a) => a.name.toLowerCase().includes(searchTerm))
    : allActions;
  const displayedActions = searchedActions.filter((a) => {
    if (guidedNames && !guidedNames.has(a.name.trim().toLowerCase())) return false;
    if (filters.favoritesOnly && !favorites.includes(a.id)) return false;
    return true;
  });

  // ── Express acquisition picker (Get Housing / Get Transportation) ───────────
  const [optionsActionId, setOptionsActionId] = useState<string | null>(null);

  // ── Cart validation ────────────────────────────────────────────────────────
  const cartActionIds = cart.map((i) => i.actionId);
  // Signature of every field that affects validation, so the query refetches
  // immediately whenever the user adjusts quantity, PTO split, or plan option.
  const cartSignature = cart.map(
    (i) =>
      `${i.actionId}:${i.quantity}:${i.timeBlocks}:${i.ptoBlocks}:${i.unpaidBlocks ?? 0}:${i.schoolBreakBlocks ?? 0}:${i.selectedOption ?? ''}:${i.selectedHousingId ?? ''}:${i.housingLocation ?? ''}:${i.selectedVehicleId ?? ''}`,
  );

  const { data: validationData, isFetching: validating } = useQuery({
    queryKey: ['cartValidation', cartSignature, gameSessionId],
    queryFn: async () => {
      if (cart.length === 0) return null;
      const quantities: Record<string, number> = {};
      const selectedOptions: Record<string, string> = {};
      const selectedHousingIds: Record<string, string> = {};
      const housingLocations: Record<string, string> = {};
      const selectedVehicleIds: Record<string, string> = {};
      cart.forEach((i) => {
        quantities[i.actionId] = i.quantity;
        if (i.selectedOption) selectedOptions[i.actionId] = i.selectedOption;
        if (i.selectedHousingId) selectedHousingIds[i.actionId] = i.selectedHousingId;
        if (i.housingLocation) housingLocations[i.actionId] = i.housingLocation;
        if (i.selectedVehicleId) selectedVehicleIds[i.actionId] = i.selectedVehicleId;
      });
      const { data } = await api.post('/actions/cart/validate', {
          gameSessionId,
          actionIds: cartActionIds,
          quantities,
          totalAllocations: true,
          activityBlocks: Object.fromEntries(cart.map((i) => [i.actionId, i.timeBlocks])),
          ptoBlocks: Object.fromEntries(cart.map((i) => [i.actionId, i.ptoBlocks])),
          unpaidBlocks: Object.fromEntries(cart.map((i) => [i.actionId, i.unpaidBlocks ?? 0])),
          schoolBreakBlocks: Object.fromEntries(cart.map((i) => [i.actionId, i.schoolBreakBlocks ?? 0])),
          selectedOptions, selectedHousingIds, housingLocations, selectedVehicleIds,
      });
      return data as {
        valid: boolean;
        totalTimeBlocks: number;
        availableTimeBlocks: number;
        totalCost: number;
         availableMoney: number;
         errors: string[];
         movingBlocks?: number;
      };
    },
    enabled: cart.length > 0 && !!gameSessionId,
    staleTime: 0,
  });

  // ── Checkout ───────────────────────────────────────────────────────────────
  interface ExecuteResponse {
    message?: string;
    expectedBabies?: number;
    educationProgramName?: string;
    divorceScheduled?: CheckoutResult['divorceScheduled'];
    success: boolean;
    lemonsEarned: number;
    pitcherLemons?: number;
    pitcherGoal?: number;
    healthChange: { temporary: number; permanent: number };
    newHealth?: number;
    newStress?: number;
    stressChange: number;
    skillGains: Record<string, number>;
    traitGains: Record<string, number>;
    totalCost: number;
    incomeEarned?: number;
    newMoney?: number;
    totalTimeBlocks: number;
  }

  const applyCheckoutResult = (data: ExecuteResponse) => {
    const healthDelta = (data.healthChange.temporary ?? 0) + (data.healthChange.permanent ?? 0);

    queryClient.invalidateQueries({ queryKey: ['actions'] });
    queryClient.invalidateQueries({ queryKey: ['recommendedActions', gameSessionId] });
    queryClient.invalidateQueries({ queryKey: financialCushionKey(playerId) });
    queryClient.invalidateQueries({ queryKey: ['timeBlocks'] });
    queryClient.invalidateQueries({ queryKey: ['timeBlockHistory'] });
    queryClient.invalidateQueries({ queryKey: ['cartValidation'] });
    for (const key of ['housing', 'playerHousing', 'vehicles', 'vehiclesOwned', 'playerBasic', 'education', 'educationCheckout', 'educationPrograms', 'playerEducation', 'jobs', 'financesExpenses', 'financesForecast']) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }

    const newMoney = data.newMoney ?? money - data.totalCost + (data.incomeEarned ?? 0);
    dispatch(setPlayerStats({ money: newMoney }));
    if (data.pitcherLemons !== undefined) dispatch(setGameState({ pitcherLemons: data.pitcherLemons, pitcherGoal: data.pitcherGoal }));

    setCheckoutResult({
      message: data.message,
      expectedBabies: data.expectedBabies,
      educationProgramName: data.educationProgramName,
      divorceScheduled: data.divorceScheduled,
      totalLemonsEarned: data.lemonsEarned,
      incomeEarned: data.incomeEarned,
      healthDelta,
      stressDelta: data.stressChange,
      skillGains: data.skillGains,
      traitGains: data.traitGains,
      newHealth: data.newHealth ?? Math.min(100, Math.max(0, health + healthDelta)),
      newStress: data.newStress ?? Math.min(100, Math.max(0, stress + data.stressChange)),
      newMoney,
    });
    setResultModalOpen(true);
  };

  const checkoutMutation = useMutation({
    mutationFn: async () => {
      const { data } = await api.post('/actions/execute', {
        gameSessionId,
        checkoutKind: 'cart',
        actions: cart.map((i) => ({
            actionId: i.actionId,
            quantity: i.quantity,
            timeBlocks: i.timeBlocks,
            ptoBlocks: i.ptoBlocks,
            unpaidBlocks: i.unpaidBlocks,
            schoolBreakBlocks: i.schoolBreakBlocks,
            selectedOption: i.selectedOption,
            selectedHousingId: i.selectedHousingId,
            housingLocation: i.housingLocation,
            selectedVehicleId: i.selectedVehicleId,
        })),
      });
      return data as ExecuteResponse;
    },
    onSuccess: (data) => {
      applyCheckoutResult(data);
      dispatch(clearCart());
      dispatch(setCartDrawerOpen(false));
    },
  });

  // Express checkout executes a single action immediately, bypassing the cart entirely.
  const expressMutation = useMutation({
    mutationFn: async (item: {
      actionId: string;
      actionName: string;
      timeBlocks: number;
      ptoBlocks: number;
      unpaidBlocks?: number;
      schoolBreakBlocks?: number;
      selectedOption?: string;
      quantity: number;
      selectedHousingId?: string;
      housingLocation?: 'city' | 'suburb';
      selectedVehicleId?: string;
      educationProgramId?: string;
      educationPartTime?: boolean;
    }) => {
      if (item.actionName === 'Apply to Adopt Child') {
        const { data } = await api.post<{ lemonsEarned?: number; message: string }>('/relationships/adopt', { gameSessionId, ageGroup: item.selectedOption });
        return { success: true, healthChange: { temporary: 0, permanent: 0 }, stressChange: 0, skillGains: {}, traitGains: {}, totalCost: 0, incomeEarned: 0,
          totalTimeBlocks: 6, lemonsEarned: data.lemonsEarned ?? 0, message: data.message } satisfies ExecuteResponse;
      }
      const { data } = await api.post('/actions/execute', {
        gameSessionId,
        checkoutKind: 'express',
        actions: [item],
      });
      return data as ExecuteResponse;
    },
    onSuccess: (data) => {
      setOptionsActionId(null);
      applyCheckoutResult(data);
    },
  });

  const expressErrorData = (expressMutation.error as {
    response?: { data?: { error?: string; errors?: string[] } };
  } | null)?.response?.data;
  const expressError = expressMutation.isError
    ? expressErrorData?.errors?.join(' ') || expressErrorData?.error || 'Express checkout failed. Please try again.'
    : null;
  const cartErrorData = (checkoutMutation.error as {
    response?: { data?: { error?: string; errors?: string[] } };
  } | null)?.response?.data;
  const cartError = checkoutMutation.isError
    ? cartErrorData?.errors?.join(' ') || cartErrorData?.error || 'Cart checkout failed. Please try again.'
    : null;

  // ── Cart handlers ──────────────────────────────────────────────────────────
  const handleExpressCheckout = useCallback((
    action: ActionItem,
    timeBlocks: number,
    ptoBlocks: number,
    selectedOption?: string,
    _selectedOptionLabel?: string,
    quantity = 1,
    unpaidBlocks = 0,
    schoolBreakBlocks = 0,
    selection?: CheckoutSelection,
  ) => {
    if (expressMutation.isPending) return;
    expressMutation.mutate({ ...selection, actionId: action.id, actionName: action.name, timeBlocks, ptoBlocks, selectedOption, quantity, unpaidBlocks, schoolBreakBlocks });
  }, [expressMutation]);

  const handleAddToCart = useCallback((
    action: ActionItem,
    timeBlocks: number,
    ptoBlocks: number,
    selectedOption?: string,
    selectedOptionLabel?: string,
    quantity = 1,
    unpaidBlocks = 0,
    schoolBreakBlocks = 0,
    selection?: CheckoutSelection,
  ) => {
    const selectedOptionData = (action.userInput?.options ?? []).find((o) => o.value === selectedOption);
    const item: CartItem = {
      ...selection,
      actionId: action.id,
      actionName: action.name,
      timeBlocks,
      ptoBlocks,
      unpaidBlocks,
      schoolBreakBlocks,
      calculatedCost: ['Remodel Home', 'Donate to Charity'].includes(action.name) ? Number(selectedOption) : action.name === 'Spend Money on Grandkids'
        ? Number(selectedOption) * Number(action.effects.grandchildCount ?? 0) : selectedOptionData?.cost ?? action.calculatedCost,
      calculatedLemons: action.calculatedLemons,
      quantity,
      executionType: action.executionType,
      frequency: action.frequency,
      category: action.category,
      requiresPTO: action.requiresPTO,
      allowsPTO: action.allowsPTO,
      selectedOption,
      selectedOptionLabel,
    };
    dispatch(addToCart(item));
  }, [dispatch]);

  const handleUpdateCartPto = useCallback((actionId: string, timeBlocks: number, ptoBlocks: number) => {
    const item = cart.find((i) => i.actionId === actionId);
    if (!item) return;
    dispatch(updateCartItem({
      actionId,
      timeBlocks,
      ptoBlocks,
      calculatedCost: item.calculatedCost,
      calculatedLemons: item.calculatedLemons,
    }));
  }, [cart, dispatch]);

  const handleRemoveFromCart = useCallback((actionId: string) => {
    dispatch(removeFromCart(actionId));
  }, [dispatch]);

  const handleUpdateCartQuantity = useCallback((actionId: string, quantity: number) => {
    dispatch(setCartItemQuantity({ actionId, quantity }));
  }, [dispatch]);

  const handleToggleFavorite = useCallback((actionId: string) => {
    dispatch(toggleFavorite(actionId));
  }, [dispatch]);

  const cartCount = cart.length;
  const cartPtoUsed = cart.reduce((s, i) => s + i.ptoBlocks, 0);
  const ptoRemaining = tbData?.ptoRemaining ?? 0;
  const unpaidRemaining = tbData?.actionTime?.unpaidBlocks ?? 0;
  const breaksRemaining = tbData?.actionTime?.schoolBreakBlocks ?? 0;
  const committedUnpaid = cart.reduce((s, i) => s + (i.unpaidBlocks ?? 0), 0);
  const committedBreaks = cart.reduce((s, i) => s + (i.schoolBreakBlocks ?? 0), 0);
  const schedule = tbData && planTime(tbData.breakdown.total, tbData.allocations, cart, tbData.cartBuckets, requiredActions, validationData?.movingBlocks);
  const remaining = schedule?.items.reduce((sum, item) => sum + (item.category === 'unused' ? item.blocks : 0), 0);

  if (!gameSessionId) {
    return (
      <Box sx={{ p: 3 }}>
        <Alert severity="warning">You must be in an active game session to view actions.</Alert>
      </Box>
    );
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: (t) => t.palette.primary.light, p: { xs: 2, md: 3 }, pb: 10 }}>
    <Box sx={{ maxWidth: 1400, mx: 'auto' }}>
      {/* Page header */}
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" fontWeight={700}>📅 Squeeze the Day</Typography>
          <Typography variant="body2" color="text.secondary">
            Choose your actions for this year
          </Typography>
        </Box>
        {/* Activity blocks summary */}
        <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
          <Stack direction="row" gap={0.5} alignItems="center">
            <Tooltip title="View History">
              <Button variant="contained" aria-label="View time block history" size="small" onClick={() => setHistoryOpen(true)} sx={{ minWidth: 36, px: 1 }}>
                <InsightsIcon fontSize="small" />
              </Button>
            </Tooltip>
            <Chip label={remaining === undefined ? 'Blocks left: —' : `${remaining} ${remaining === 1 ? 'block' : 'blocks'} left`}
              color={schedule?.overbooked ? 'error' : 'default'} variant="outlined" sx={{ fontWeight: 600 }} />
          </Stack>
          <Chip
            label={`🏖️ ${cartPtoUsed} / ${ptoRemaining} PTO used`}
            color={cartPtoUsed > ptoRemaining ? 'error' : ptoRemaining === 0 ? 'default' : 'default'}
            variant="outlined"
            sx={{ fontWeight: 600, opacity: ptoRemaining === 0 ? 0.5 : 1 }}
          />
          {unpaidRemaining > 0 && <Chip label={`${unpaidRemaining} unpaid leave left`} variant="outlined" />}
          {breaksRemaining > 0 && <Chip label={`${breaksRemaining} School Break left`} variant="outlined" />}
        </Stack>
      </Stack>

      {/* Time block visualizer */}
      <Box sx={{ mb: 2 }}>
        <TimeBlockVisualizer items={schedule?.items} overbooked={schedule?.overbooked} loading={tbLoading} />
      </Box>
{availableAdoptions.data?.map(({ id }) => <Alert key={id} severity="info" action={<Button disabled={acceptAdoption.isPending}
        onClick={() => acceptAdoption.mutate(id)}>Accept adoption</Button>}>
        A child is available. Accept to welcome them next year for two activity blocks.
      </Alert>)}
      {acceptAdoption.data && <Alert severity="success">{acceptAdoption.data.message}</Alert>}
      {acceptAdoption.error && <Alert severity="error">{(acceptAdoption.error as { response?: { data?: { error?: string; reasons?: string[] } } }).response?.data?.reasons?.join(' ') ||
        (acceptAdoption.error as { response?: { data?: { error?: string } } }).response?.data?.error || 'Could not accept adoption.'}</Alert>}
      <TimeBlockHistoryDialog open={historyOpen} onClose={() => setHistoryOpen(false)} playerId={playerId} />

       {/* Tips & Guidance (collapsible) */}
      <Paper variant="outlined" sx={{ mb: 2, borderRadius: 2, bgcolor: 'rgba(255,255,255,0.7)' }}>
        <Box
          sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2, py: 1.25, cursor: 'pointer', userSelect: 'none' }}
           onClick={toggleTips}
          role="button"
          aria-expanded={tipsOpen}
        >
           <Typography variant="body2" fontWeight={700} color="primary.main">💡 Tips & Guidance</Typography>
          <IconButton size="small" sx={{ p: 0 }}>
            {tipsOpen ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
          </IconButton>
        </Box>
        <Collapse in={tipsOpen}>
          <Divider />
          <Stack spacing={1.5} sx={{ px: 2, py: 1.5 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: { xs: 1.5, sm: 3 }, alignItems: 'start' }}>
              <Stack spacing={1.5}>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>‼️ Required & Recommended Actions</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Check both tabs below when planning your year. Finish any <b>Required Actions</b> before the year ends, and review <b>Recommended Actions</b> for optional suggestions based on your situation.
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>⚡ Express Checkout vs Add to Cart</Typography>
                  <Typography variant="body2" color="text.secondary">
                    <b>Add to Cart</b> saves your choices so you can review the plan before committing.
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    <b>Express Checkout</b> executes immediately. For actions with extra choices, use <b>View Options</b> to configure them first.
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>🤝 Good Deed Actions</Typography>
                  <Typography variant="body2" color="text.secondary">
                  Actions marked <b>Good Deed</b> earn their usual lemons times your good-deed multiplier. Every five completed good deeds increases that multiplier by one.
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>👴 Senior Discount (Age 65+)</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Players aged 65 and older automatically receive a discounted price on actions marked <b>Senior Discount</b>. The reduced cost is shown on the card.
                  </Typography>
                </Box>
              </Stack>
              <Stack spacing={1.5}>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>🏖️ Paid Time Off (PTO)</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Paid PTO comes from eligible jobs. Mental health days use unpaid leave from scheduled work, which reduces this year’s pay. School breaks do not qualify.
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>⏳ Use leftover time blocks</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Have activity or School Break blocks left before year-end? Relax is free and repeatable, and you can spend one block at a time.
                  </Typography>
                  <Button size="small" variant="contained" onClick={() => selectGuidance(relaxTip)} sx={{ mt: 0.5 }}>Relax</Button>
                </Box>
                <Box>
                  <Typography variant="body2" fontWeight={700} color="primary.main" sx={{ mb: 0.75 }}>📋 Action Restrictions to Keep in Mind</Typography>
                  <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2.5 }}>
                    {[
                      'Some actions require you to be enrolled in school - make sure to take advantage of them if you want while in school.',
                      'Childcare-related actions become available once you have children.',
                      'You will no longer be eligible for actions with a max age limit (e.g., Age ≤ 55) once you age out.',
                      'Retirement unlocks new leisure actions and removes work-time constraints.',
                    ].map((tip) => (
                      <Typography key={tip} component="li" variant="body2" color="text.secondary">{tip}</Typography>
                    ))}
                  </Stack>
                </Box>
              </Stack>
            </Box>
            {playerId && gameSessionId && (
              <FinancialCushionTip key={playerId} playerId={playerId} gameSessionId={gameSessionId} />
            )}
          </Stack>
        </Collapse>
       </Paper>

       <ActionGuidance
         required={requiredGuidance}
         recommended={recommendedGuidance}
         requiredLoading={tbLoading}
         requiredError={tbError}
         recommendedLoading={recommendations.isLoading}
         recommendedError={recommendations.isError}
         selectedId={selectedGuidance?.id}
         onSelect={selectGuidance}
        />

        {tbData && requiredActions.some(({ actionName, blocks }) => actionName === 'Get Housing' && blocks > tbData.actionTime.activityBlocks + tbData.actionTime.schoolBreakBlocks) && (
          <Alert severity="warning" sx={{ mb: 2 }} action={<Button component={Link} to="/housing" color="inherit">Open Housing</Button>}>
            You need to move but don’t have enough time blocks for Get Housing. Choose an eligible place directly on the Housing page to continue this year.
          </Alert>
        )}

        {/* Search bar */}
       <DebouncedSearchInput key={`${gameSessionId}:${searchReset}`} initialValue={filters.search} onSearch={handleSearch} />

      {/* Filters */}
      <ActionFilters
        filters={filters}
        onChange={(partial) => dispatch(setFilters(partial))}
         onReset={clearFilters}
         guidanceActive={!!selectedGuidance}
       />
       {selectedGuidance && (
         <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1} sx={{ mb: 1.5 }}>
           <Chip label={`${isRequiredGuidance ? 'Required: ' : selectedGuidance.id === relaxTip.id ? '' : 'Recommended: '}${selectedGuidance.label}`}
             onDelete={() => setGuidanceId(null)} />
         </Stack>
       )}

      {/* Results count + Sort — matching jobs page layout */}
      {!actionsLoading && (
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1.5 }}>
          <Stack direction="row" alignItems="center" spacing={1}>
            <Typography variant="body2" color="text.secondary">
              {displayedActions.length} action{displayedActions.length !== 1 ? 's' : ''} found
            </Typography>
            {actionsFetching && !actionsLoading && (
              <>
                <Divider orientation="vertical" flexItem />
                <CircularProgress size={14} />
                <Typography variant="body2" color="text.secondary">Searching…</Typography>
              </>
            )}
          </Stack>
          <FormControl size="small" sx={{ width: 220 }}>
            <InputLabel>Sort by</InputLabel>
            <Select
              value={filters.sort}
              label="Sort by"
              onChange={(e) => dispatch(setFilters({ sort: e.target.value as typeof filters.sort }))}
              sx={{ bgcolor: 'rgba(255,255,255,0.6)' }}
            >
              {SORT_OPTIONS.map((o) => (
                <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>
              ))}
            </Select>
          </FormControl>
        </Stack>
      )}

      {/* Error state */}
      {isError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          Failed to load actions. Make sure you are connected to the game server.
        </Alert>
      )}

      {/* Action grid */}
      {actionsLoading ? (
        <Grid container spacing={2}>
          {Array.from({ length: 6 }).map((_, i) => (
            <Grid item xs={12} sm={6} md={4} key={i}>
              <Skeleton variant="rounded" height={180} />
            </Grid>
          ))}
        </Grid>
      ) : displayedActions.length === 0 ? (
        <Box sx={{ textAlign: 'center', py: 6 }}>
          <Typography variant="h6" color="text.secondary">No actions found</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Try adjusting your filters or search term.
          </Typography>
        </Box>
      ) : (
        <MasonryActionGrid
          actions={displayedActions}
          renderAction={(action) => {
            const cartItem = cart.find((i) => i.actionId === action.id);
            return (
              <ActionCard
                action={action}
                isFavorite={favorites.includes(action.id)}
                inCart={!!cartItem}
                cartTimeBlocks={cartItem?.timeBlocks}
                cartPtoBlocks={cartItem?.ptoBlocks}
                cartUnpaidBlocks={cartItem?.unpaidBlocks}
                cartSchoolBreakBlocks={cartItem?.schoolBreakBlocks}
                unpaidRemaining={action.name === 'Take a Mental Health Day'
                  ? Math.min(unpaidRemaining - committedUnpaid, tbData?.actionTime.mentalHealthLeaveBlocks ?? 0)
                  : unpaidRemaining - committedUnpaid}
                schoolBreakRemaining={breaksRemaining - committedBreaks}
                cartQuantity={cartItem?.quantity}
                cartSelectedOptionLabel={cartItem?.selectedOptionLabel}
                ptoRemaining={ptoRemaining}
                ptoCommitted={cart
                  .filter((i) => i.actionId !== action.id)
                  .reduce((s, i) => s + i.ptoBlocks, 0)}
                onToggleFavorite={handleToggleFavorite}
                onAddToCart={handleAddToCart}
                onExpressCheckout={handleExpressCheckout}
                expressCheckingOut={expressMutation.isPending && expressMutation.variables?.actionId === action.id}
                expressCheckoutPending={expressMutation.isPending}
                onRemoveFromCart={handleRemoveFromCart}
                onUpdateCartPto={handleUpdateCartPto}
                expressError={optionsActionId === action.id && expressMutation.variables?.actionId === action.id ? expressError : null}
                optionsOpen={optionsActionId === action.id}
                onOpenOptions={() => { expressMutation.reset(); setOptionsActionId(action.id); }}
                onCloseOptions={() => { expressMutation.reset(); setOptionsActionId(null); }}
              />
            );
          }}
        />
      )}

      {/* Floating cart button */}
      <Fab
        color="primary"
        aria-label="Open cart"
        onClick={() => dispatch(setCartDrawerOpen(true))}
        sx={{
          position: 'fixed',
          bottom: { xs: 72, md: 24 },
          right: 24,
          zIndex: 1200,
        }}
      >
        <Badge badgeContent={cartCount} color="error" max={99}>
          <ShoppingCartIcon />
        </Badge>
      </Fab>

      {/* Cart drawer */}
      <CartDrawer
        open={cartDrawerOpen}
        onClose={() => dispatch(setCartDrawerOpen(false))}
        cart={cart}
        onRemove={handleRemoveFromCart}
        onClear={() => dispatch(clearCart())}
        onCheckout={() => checkoutMutation.mutate()}
        onUpdatePto={handleUpdateCartPto}
        onUpdateQuantity={handleUpdateCartQuantity}
        ptoRemaining={ptoRemaining}
        validation={validationData ?? null}
        validating={validating}
        checkingOut={checkoutMutation.isPending}
        checkoutError={cartError}
        requiredActions={requiredActions}
      />

      {/* Checkout result modal */}
      <CheckoutResultModal
        open={resultModalOpen}
        result={checkoutResult}
        onClose={() => {
          setResultModalOpen(false);
          setCheckoutResult(null);
        }}
      />

      {expressError && expressMutation.variables?.actionId !== optionsActionId && <Alert severity="error" sx={{ mt: 2 }}>{expressError}</Alert>}
    </Box>
    </Box>
  );
}
