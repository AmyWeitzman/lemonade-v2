import { useQuery } from '@tanstack/react-query';
import api from '../../lib/api';

export interface FinancialCushion {
  level: number;
  target: number;
  current: number;
  difference: number;
}

export const financialCushionKey = (playerId: string | null) => ['financialCushion', playerId] as const;

export function useFinancialCushion(playerId: string | null, refetchInterval?: number) {
  return useQuery({
    queryKey: financialCushionKey(playerId),
    queryFn: async ({ signal }) => (await api.get<FinancialCushion>(`/players/${playerId}/financial-cushion`, { signal })).data,
    enabled: !!playerId,
    staleTime: 5_000,
    refetchInterval,
  });
}

export const cushionCurrency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 0,
});
