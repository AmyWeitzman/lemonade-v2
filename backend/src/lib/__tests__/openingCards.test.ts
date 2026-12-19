import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { CardRow } from '../cards';
import { backfillFirstYearOpening, dealOpeningCards, finishPendingYearOpening } from '../openingCards';
import { prisma } from '../prisma';
import { YEAR_OPENING, YEAR_OPENING_PENDING } from '../yearOpening';

vi.mock('../prisma', () => ({ prisma: { $transaction: vi.fn(), cardEvent: { findFirst: vi.fn() } } }));

const ordinary: CardRow = {
  id: 'joke', name: 'Hear a Funny Joke', description: '', type: 'good', frequency: 4, requirements: {},
  effects: { stress: -1 }, isGoodDeedOpportunity: false, goodDeedOptions: [],
};

function fixture(year: number, deck: CardRow[], playerIds = ['one']) {
  const state = {
    players: playerIds.map((id) => ({ id, age: 18 + year, isAlive: true, isInitialized: true, yearComplete: false,
      stress: 5, skills: {}, traits: {}, chronicConditions: [], vehicleOwnerships: [], housingOwnerships: [],
      employments: [], children: [], pets: [] })),
    markers: year === 0 ? [] : playerIds.map((playerId) => ({ id: `notice-${playerId}`, playerId, category: YEAR_OPENING_PENDING })),
    cards: deck.slice(),
    events: [] as { id: string; playerId: string; year: number; cardId: string }[],
  };
  const findEvent = (events: typeof state.events, where: { playerId: string; year: number; id: { startsWith: string } }) =>
    events.find((event) => event.playerId === where.playerId && event.year === where.year && event.id.startsWith(where.id.startsWith));
  const emit = vi.fn();
  const io = { to: () => ({ emit }) } as unknown as Parameters<typeof finishPendingYearOpening>[0];
  let failFor: string | undefined;
  vi.mocked(prisma.cardEvent.findFirst).mockImplementation(({ where }: any) => Promise.resolve(findEvent(state.events, where)) as any);
  vi.mocked(prisma.$transaction).mockImplementation((async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    const draft = structuredClone(state);
    const tx = {
      gameSession: { findUniqueOrThrow: async () => ({ currentYear: year, status: 'active' }) },
      player: {
        findUniqueOrThrow: async ({ where }: { where: { id: string } }) => draft.players.find(({ id }) => id === where.id),
        findMany: async () => draft.players,
        update: async ({ where, data }: { where: { id: string }; data: { stress: number } }) => {
          draft.players.find(({ id }) => id === where.id)!.stress = data.stress;
        },
      },
      card: {
        findMany: async ({ where }: { where: { id: { not: string } } }) => draft.cards.filter(({ id }) => id !== where.id.not),
        upsert: async ({ create }: { create: CardRow }) => {
          const existing = draft.cards.find(({ id }) => id === create.id);
          if (existing) return existing;
          draft.cards.push(create);
          return create;
        },
      },
      cardEvent: {
        findFirst: async ({ where }: { where: Parameters<typeof findEvent>[1] }) => findEvent(draft.events, where),
        create: async ({ data }: { data: (typeof state.events)[number] }) => {
          if (data.playerId === failFor) throw new Error('Simulated deal failure');
          draft.events.push(data);
        },
      },
      notification: {
        findMany: async ({ where }: { where: { category: string } }) => draft.markers.filter((marker) => marker.category === where.category),
        updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: { category: string } }) => {
          for (const marker of draft.markers) if (where.id.in.includes(marker.id)) marker.category = data.category;
        },
      },
    } as unknown as Prisma.TransactionClient;
    const result = await work(tx);
    Object.assign(state, draft);
    return result;
  }) as typeof prisma.$transaction);
  return { state, io, emit, failDealFor: (id?: string) => { failFor = id; } };
}

describe('opening card persistence', () => {
  it('deals at profile confirmation and backfills an already-confirmed player exactly once', async () => {
    const { state } = fixture(0, [ordinary], ['one', 'two']);
    await prisma.$transaction((tx) => dealOpeningCards(tx, 'one', 'game', 0));
    expect(await backfillFirstYearOpening('one', 'game')).toEqual([]);
    expect(await backfillFirstYearOpening('two', 'game')).toHaveLength(1);
    expect(await backfillFirstYearOpening('two', 'game')).toEqual([]);
    expect(state.events.map(({ playerId, cardId }) => [playerId, cardId])).toEqual([['one', 'joke'], ['two', 'joke']]);
    expect(state.players.map(({ stress }) => stress)).toEqual([4, 4]);
  });

  it.each([
    ['empty deck', []],
    ['no playable cards', [
      { ...ordinary, requirements: { hasCar: true } },
      { ...ordinary, id: 'unsupported', effects: { loseJob: true } },
    ]],
  ] as const)('saves one eligible fallback for %s', async (_name, deck) => {
    const { state } = fixture(0, [...deck]);
    const deals = await backfillFirstYearOpening('one', 'game');
    expect(deals.map(({ card }) => card.name)).toEqual(['A Quiet Day']);
    expect(deals[0].card.requirements).toEqual({});
    expect(state.events).toHaveLength(1);
    expect(state.events[0].cardId).toBe(deals[0].card.id);
  });

  it('recovers the same year after a failed deal and broadcasts only once after saving the full batch', async () => {
    const { state, io, emit, failDealFor } = fixture(1, [ordinary], ['one', 'two']);
    failDealFor('two');
    await expect(finishPendingYearOpening(io, 'game', 1)).rejects.toThrow('Simulated deal failure');
    expect(state.events).toHaveLength(0);
    expect(state.players.map(({ stress }) => stress)).toEqual([5, 5]);
    expect(state.markers.map(({ category }) => category)).toEqual([YEAR_OPENING_PENDING, YEAR_OPENING_PENDING]);
    expect(emit).not.toHaveBeenCalled();

    failDealFor();
    await finishPendingYearOpening(io, 'game', 1);
    await finishPendingYearOpening(io, 'game', 1);
    expect(state.events.map(({ year }) => year)).toEqual([1, 1]);
    expect(state.markers.map(({ category }) => category)).toEqual([YEAR_OPENING, YEAR_OPENING]);
    expect(state.players.map(({ age, stress }) => [age, stress])).toEqual([[19, 4], [19, 4]]);
    expect(emit.mock.calls.filter(([event]) => event === 'yearStarted')).toEqual([
      ['yearStarted', { year: 1, gameSessionId: 'game', playerAges: { one: 19, two: 19 } }],
    ]);
  });
});
