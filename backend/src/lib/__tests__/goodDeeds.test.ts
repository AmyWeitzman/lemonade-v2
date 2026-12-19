import { describe, expect, it, vi } from 'vitest';
import { ANNUAL_GOOD_DEED_OPTIONS, broadcastCardDraw, getBadDeedMultiplier, pickOpeningCards, type CardRow } from '../cards';
import { resolveOpeningEffect, supportsOpeningEffect } from '../openingCards';
import { actionDeedReward, cardDeedOptions } from '../goodDeeds';
import { annualDeedAmounts, isReminder } from '../yearOpening';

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

  it('makes all 13 deeds available and previews the actual annual reward and capped penalty', () => {
    expect(new Set(ANNUAL_GOOD_DEED_OPTIONS).size).toBe(13);
    expect(annualDeedAmounts(5, 10, 2)).toEqual({ goodMultiplier: 2, badMultiplier: 3, reward: 4, loss: 2 });
    expect(annualDeedAmounts(4, 5, 0).loss).toBe(0);
    expect(annualDeedAmounts(0, 5, 20).loss).toBe(2);
  });

  it('distinguishes life announcements from reminders even when both are warnings', () => {
    expect(isReminder({ title: 'Pet Passed Away', type: 'warning', actionRequired: false })).toBe(false);
    expect(isReminder({ title: 'Final Year of School', type: 'info', actionRequired: false })).toBe(true);
    expect(isReminder({ title: 'CPR Certification Expired', type: 'warning', actionRequired: true })).toBe(true);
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

  const player = { id: 'drawer', age: 20, location: 'city', cardsReceivedThisYear: 0, health: 99,
    traits: {}, skills: {}, hasHealthInsurance: true, employments: [], spouse: null,
    vehicleOwnerships: [], housingOwnerships: [], children: [], pets: [] };
  const card: CardRow = { id: 'card', name: 'Food Poisoning', description: '', type: 'bad', requirements: {}, effects: { stress: 2 }, frequency: 1, isGoodDeedOpportunity: true, goodDeedOptions: [] };

  it('deals one to three distinct eligible cards', () => {
    const pool = [card, { ...card, id: 'duplicate' }, { ...card, name: 'Lottery' }, { ...card, name: 'Gift' },
      { ...card, name: 'Car trouble', requirements: { hasCar: true } }];
    expect(pickOpeningCards(pool, player, () => 0)).toEqual([card]);
    const random = vi.fn().mockReturnValueOnce(0.99).mockReturnValue(0);
    expect(pickOpeningCards(pool, player, random).map(({ name }) => name)).toEqual(['Food Poisoning', 'Lottery', 'Gift']);
  });

  it('describes actual capped and insured card effects', () => {
    const before = { money: 100, health: 99, maxHealth: 100, stress: 99, temporaryHealthDebt: 0, autoInsuranceRate: 1,
      skills: {}, traits: {}, chronicConditionCount: 0 };
    const result = resolveOpeningEffect({ ...card, effects: { healthTemp: -2, stress: 5, timeBlocks: -2, costWithInsurance: 25, costWithoutInsurance: 100 } }, player, before);
    expect(result.after).toMatchObject({ money: 75, health: 97, stress: 100, temporaryHealthDebt: 2 });
    expect(result.consequences).toEqual(['You paid $25.', 'You lost 2 activity time blocks.', 'Health decreased by 2 points.', 'Stress increased by 1 point.']);
    expect(supportsOpeningEffect({ ...card, effects: { stress: 1, insurance: {} } })).toBe(false);
  });

  it('offers a deed to the other players when broadcasting a saved event', () => {
    const emit = vi.fn();
    const except = vi.fn().mockReturnValue({ emit });
    const io = { to: vi.fn().mockReturnValue({ emit, except }) } as unknown as Parameters<typeof broadcastCardDraw>[0];
    broadcastCardDraw(io, 'game', 'drawer', 'event', card);
    expect(except).toHaveBeenCalledWith('player:drawer');
    expect(emit).toHaveBeenCalledWith('goodDeedOpportunity', { fromPlayerId: 'drawer', cardEventId: 'event' });
  });
});
