import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { ANNUAL_GOOD_DEED_OPTIONS, attemptCardDrawForYear, getBadDeedMultiplier, pickAnnualGoodDeedOptions } from '../cards';
import { actionDeedReward, cardDeedOptions } from '../goodDeeds';

describe('Good Deed Lemons', () => {
  it('starts a new reward tier after five completed deeds and leaves ordinary action rewards alone', () => {
    const good = { isGoodDeedOpportunity: true };
    expect(actionDeedReward(3, good, 4)).toEqual({ lemons: 3, goodDeeds: 1 });
    expect(actionDeedReward(3, good, 5)).toEqual({ lemons: 6, goodDeeds: 1 });
    expect(actionDeedReward(3, good, 10)).toEqual({ lemons: 9, goodDeeds: 1 });
    expect(actionDeedReward(3, {}, 10)).toEqual({ lemons: 3, goodDeeds: 0 });
    expect(actionDeedReward(0, { ...good, isGoodDeedOpportunityOnCompletion: true }, 10).goodDeeds).toBe(0);
    expect([4, 5, 10].map(getBadDeedMultiplier)).toEqual([1, 2, 3]);
  });

  it('presents three distinct choices from the shared annual pool', () => {
    const options = pickAnnualGoodDeedOptions('test-game', 7);
    expect(new Set(options).size).toBe(3);
    expect(options.every((option) => (ANNUAL_GOOD_DEED_OPTIONS as readonly string[]).includes(option))).toBe(true);
    expect(pickAnnualGoodDeedOptions('test-game', 7)).toEqual(options);
    expect(pickAnnualGoodDeedOptions('test-game', 8)).not.toEqual(options);
  });

  it('uses the card-specific choice index and checks its cost, time and compassion', () => {
    const options = [
      { description: 'Local ride', location: 'same_home_and_work', cost: 0, timeBlocks: 0 },
      { description: 'Long ride', location: 'different_location', cost: 0, timeBlocks: 2 },
      { description: 'Buy groceries', cost: 50, timeBlocks: 0 },
      { description: 'Care for them', minCompassion: 80, cost: 0, timeBlocks: 0 },
    ];
    const player = { location: 'city', employments: [], money: 49, traits: { compassion: 79 } };
    const source = { location: 'suburb', employments: [] };
    expect(cardDeedOptions(options, player, source, 1).map(({ index, unavailableReason }) => [index, unavailableReason])).toEqual([
      [1, 'Not enough activity time blocks.'], [2, 'Not enough money.'], [3, 'Requires 80 compassion.'],
    ]);
    expect(cardDeedOptions(options, { ...player, money: 50, traits: { compassion: 80 } }, source, 2)
      .every((option) => option.unavailableReason === null)).toBe(true);
  });

  it('offers a good deed to the other players only after the card draw is saved', async () => {
    const card = { id: 'card', name: 'Food Poisoning', type: 'bad', requirements: {}, effects: {}, frequency: 1, isGoodDeedOpportunity: true };
    const emit = vi.fn();
    const except = vi.fn().mockReturnValue({ emit });
    const io = { to: vi.fn().mockReturnValue({ emit, except }) } as unknown as Parameters<typeof attemptCardDrawForYear>[2];
    const create = vi.fn().mockResolvedValue({ id: 'event' });
    const tx = { player: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, cardEvent: { create } };
    const prisma = { card: { findMany: vi.fn().mockResolvedValue([card]) }, $transaction: async (work: (client: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await attemptCardDrawForYear({ id: 'drawer', age: 20, location: 'city', cardsReceivedThisYear: 0, gameSessionId: 'game',
        vehicleOwnerships: [], housingOwnerships: [], children: [], pets: [] }, prisma, io, 'game', 7);
      expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ year: 7, cardId: 'card' }) });
      expect(except).toHaveBeenCalledWith('player:drawer');
      expect(emit).toHaveBeenCalledWith('goodDeedOpportunity', { fromPlayerId: 'drawer', cardEventId: 'event' });
      expect(create.mock.invocationCallOrder[0]).toBeLessThan(emit.mock.invocationCallOrder[0]);
    } finally {
      random.mockRestore();
    }
  });
});
