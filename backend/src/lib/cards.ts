/**
 * Card System — Random Event Drawing & Effect Application
 *
 * Implements weighted opening card selection,
 * card effect application, and good deed multiplier logic.
 *
 * Requirements: Req 9 (Card System), Req 19 (Good Deed System), Req 55 (probability)
 */

import type { Server } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData,
} from '../socket/events';

type IO = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

// ─── Types ────────────────────────────────────────────────────────────────────

/** Minimal player shape needed for card eligibility checks */
export interface CardEligibilityPlayer {
  id: string;
  age: number;
  location: string;
  cardsReceivedThisYear: number;
  vehicleOwnerships: Array<{ endAge: number | null; isSpouseVehicle: boolean; yearsOwned: number; vehicle: { type: string; ageVariant: string } }>;
  housingOwnerships: Array<{ endAge: number | null; housing: { type: string; name: string } }>;
  children: Array<{ age: number }>;
  pets: Array<{ isAlive: boolean }>;
  health: number;
  traits: unknown;
  skills: unknown;
}

/** Card requirements shape stored as JSONB */
interface CardRequirements {
  minAge?: number;
  maxAge?: number;
  hasVehicle?: boolean;
  hasHome?: boolean;
  hasChildren?: boolean;
  hasPets?: boolean;
  location?: string;
  [key: string]: unknown;
}

/** Minimal card shape returned from Prisma */
export interface CardRow {
  id: string;
  name: string;
  description: string;
  type: string;
  frequency: number;
  requirements: unknown;
  effects: unknown;
  isGoodDeedOpportunity: boolean;
  goodDeedOptions: unknown;
}

// ─── Eligibility Check ────────────────────────────────────────────────────────

/**
 * Returns true if the player meets all requirements on the card.
 * Req 9.3 — only draw eligible cards.
 */
export function checkCardEligibility(card: CardRow, player: CardEligibilityPlayer): boolean {
  const req = (card.requirements ?? {}) as CardRequirements;

  if (req.minAge !== undefined && player.age < req.minAge) return false;
  if (req.maxAge !== undefined && player.age > req.maxAge) return false;

  if (req.hasVehicle) {
    const hasActiveVehicle = player.vehicleOwnerships.some((v) => v.endAge === null);
    if (!hasActiveVehicle) return false;
  }

  if (req.hasHome) {
    const hasOwnedHome = player.housingOwnerships.some(
      (h) => h.endAge === null && h.housing.type !== 'parent' && h.housing.type !== 'dorm',
    );
    if (!hasOwnedHome) return false;
  }

  if (req.hasChildren) {
    const hasChildUnder18 = player.children.some((c) => c.age < 18);
    if (!hasChildUnder18) return false;
  }

  if (req.hasPets) {
    const hasLivingPet = player.pets.some((p) => p.isAlive);
    if (!hasLivingPet) return false;
  }

  if (req.location && req.location !== 'both' && player.location !== req.location) return false;

  const activeVehicles = player.vehicleOwnerships.filter((v) => v.endAge === null);
  const housing = player.housingOwnerships.find((h) => h.endAge === null)?.housing;
  const communal = ['parent', 'dorm'].includes(housing?.type ?? '') || housing?.name === 'Room for Rent';
  if (req.notCommunalHousing && (!housing || communal)) return false;
  if (Array.isArray(req.housing)) {
    const name = housing?.name.toLowerCase().replace(/\s*\(.*\)/, '').replace(/['’]/g, '').replace(/[- ]/g, '_');
    if (!name || !req.housing.includes(name)) return false;
  }
  if (req.hasChildUnder26 && !player.children.some((child) => child.age < 26)) return false;
  if (req.notPublicTransit && activeVehicles.some((v) => !v.isSpouseVehicle && v.vehicle.type === 'public_transit')) return false;
  const inRange = (value: number, range: unknown, inclusiveMax = false) => {
    const { min, max } = (range ?? {}) as { min?: number; max?: number };
    return (min === undefined || value >= min) && (max === undefined || (inclusiveMax ? value <= max : value < max));
  };
  if (!inRange(player.health, req.health) || !inRange((player.traits as Record<string, number>)?.caution ?? 0, req.caution)
    || !inRange((player.skills as Record<string, number>)?.technology ?? 0, req.technology)) return false;
  if ((req.hasCar || req.vehicle || req.owner || req.carAge || req.vehicleAge) && !activeVehicles.some((v) =>
    (!req.hasCar || v.vehicle.type === 'car') && (!req.vehicle || v.vehicle.type === req.vehicle) &&
    (req.owner ? v.isSpouseVehicle === (req.owner === 'spouse') : !v.isSpouseVehicle) &&
    inRange(v.yearsOwned + (v.vehicle.ageVariant === 'used_10yr' ? 10 : v.vehicle.ageVariant === 'used_5yr' ? 5 : 0), req.carAge ?? req.vehicleAge, true))) return false;

  return true;
}

// ─── drawCard ─────────────────────────────────────────────────────────────────

/**
 * Filter eligible cards for the player, then do weighted random selection
 * based on each card's `frequency` value.
 *
 * Req 9.1 — draw random cards; Req 9.2 — weight by frequency; Req 9.3 — eligibility.
 */
export function pickOpeningCards(cards: CardRow[], player: CardEligibilityPlayer, random = Math.random) {
  const selected: CardRow[] = [];
  let eligible = cards.filter((card) => card.frequency > 0 && checkCardEligibility(card, player));
  const count = 1 + Math.floor(random() * 3);
  while (selected.length < count && eligible.length) {
    let roll = random() * eligible.reduce((sum, card) => sum + card.frequency, 0);
    const card = eligible.find((candidate) => (roll -= candidate.frequency) < 0)!;
    selected.push(card);
    eligible = eligible.filter((candidate) => candidate.name !== card.name);
  }
  return selected;
}

export function broadcastCardDraw(io: IO, sessionId: string, playerId: string, eventId: string, card: CardRow) {
  io.to(`game:${sessionId}`).emit('cardDrawn', {
    playerId,
    card: {
      id: card.id,
      name: card.name,
      description: card.description,
      type: card.type as 'good' | 'bad',
      effects: card.effects as Record<string, unknown>,
    },
  });

  if (card.isGoodDeedOpportunity) {
    io.to(`game:${sessionId}`).except(`player:${playerId}`).emit('goodDeedOpportunity', {
      fromPlayerId: playerId,
      cardEventId: eventId,
    });
  }

}

// ─── Good Deed Multipliers ────────────────────────────────────────────────────

/**
 * Good_Deed_Multiplier = 1 + floor(goodDeedCount / 5)
 * Req 19.3 — every 5 good deeds adds +1 to the multiplier.
 */
export function getGoodDeedMultiplier(goodDeedCount: number): number {
  return 1 + Math.floor(goodDeedCount / 5);
}

/**
 * Bad_Deed_Multiplier = 1 + floor(badDeedCount / 5)
 * Req 19.4 — every 5 bad deeds adds +1 to the penalty multiplier.
 */
export function getBadDeedMultiplier(badDeedCount: number): number {
  return 1 + Math.floor(badDeedCount / 5);
}

// ─── Card Effects ─────────────────────────────────────────────────────────────

/** Shape of the effects JSONB column on a Card */
export interface CardEffects {
  cost?: number;
  healthTemporary?: number;
  healthPermanent?: number;
  stress?: number;
  /**
   * Insurance surcharge multiplier for the current year (e.g. 0.5 = +50% for at-fault accident).
   * Per game rules: at-fault accident = +50%, not-at-fault = +20%.
   */
  insuranceSurcharge?: number;
  insuranceAffected?: 'health' | 'auto' | 'home';
  skills?: Record<string, number>;
  traits?: Record<string, number>;
  other?: string[];
}

/** Player state fields that card effects can mutate */
export interface CardEffectTarget {
  money: number;
  health: number;
  maxHealth: number;
  temporaryHealthDebt: number;
  stress: number;
  autoInsuranceRate: number;
  skills: Record<string, number>;
  traits: Record<string, number>;
  chronicConditionCount: number;
}

/**
 * Apply a card's effects to a mutable player state snapshot.
 * Returns the mutated snapshot — does NOT write to the DB.
 *
 * Req 9.4 — apply costs, health, stress, skills, traits, insurance changes.
 * Req 9.8 — track temporary vs permanent health changes.
 */
export function applyCardEffects(
  state: CardEffectTarget,
  effects: CardEffects,
): CardEffectTarget {
  const result = { ...state };

  // ── Cost ──────────────────────────────────────────────────────────────────
  if (effects.cost) {
    result.money = result.money - effects.cost;
  }

  // ── Temporary health (auto-restores next year) ────────────────────────────
  if (effects.healthTemporary) {
    const delta = effects.healthTemporary;
    if (delta > 0) {
      const gain =
        result.chronicConditionCount > 0 ? Math.ceil(delta * 0.8) : delta;
      result.health = Math.min(result.health + gain, result.maxHealth);
    } else {
      const actualLoss = Math.min(-delta, result.health);
      result.health = Math.max(0, result.health + delta);
      result.temporaryHealthDebt += actualLoss;
    }
  }

  // ── Permanent health (affects both health and maxHealth) ──────────────────
  if (effects.healthPermanent) {
    const delta = effects.healthPermanent;
    if (delta > 0) {
      result.maxHealth = Math.min(100, result.maxHealth + delta);
      const gain =
        result.chronicConditionCount > 0 ? Math.ceil(delta * 0.8) : delta;
      result.health = Math.min(result.health + gain, result.maxHealth);
    } else {
      result.maxHealth = Math.max(0, result.maxHealth + delta);
      result.health = Math.max(0, result.health + delta);
      result.health = Math.min(result.health, result.maxHealth);
    }
  }

  // ── Stress ────────────────────────────────────────────────────────────────
  if (effects.stress) {
    result.stress = Math.min(100, Math.max(0, result.stress + effects.stress));
  }

  // ── Insurance surcharge (accident penalty) ───────────────────────────────
  // Req 9.9 — apply insurance rate increase for the current year.
  // At-fault accident = +50% (insuranceSurcharge: 0.5), not-at-fault = +20% (0.2).
  if (effects.insuranceSurcharge && effects.insuranceAffected === 'auto') {
    result.autoInsuranceRate = result.autoInsuranceRate * (1 + effects.insuranceSurcharge);
  }

  // ── Skills ────────────────────────────────────────────────────────────────
  if (effects.skills) {
    result.skills = { ...result.skills };
    for (const [key, val] of Object.entries(effects.skills)) {
      result.skills[key] = Math.min(100, Math.max(0, (result.skills[key] ?? 0) + val));
    }
  }

  // ── Traits ────────────────────────────────────────────────────────────────
  if (effects.traits) {
    result.traits = { ...result.traits };
    for (const [key, val] of Object.entries(effects.traits)) {
      result.traits[key] = Math.min(100, Math.max(0, (result.traits[key] ?? 0) + val));
    }
  }

  return result;
}

// ─── Annual Good Deed Options ─────────────────────────────────────────────────

/** The fixed pool of annual good deed options (Req 19.9) */
export const ANNUAL_GOOD_DEED_OPTIONS = [
  'Help an old lady cross the street',
  'Open the door for someone',
  'Read to kids at public library',
  'Pick up trash at park',
  'Let someone go ahead of you in line',
  'Give a compliment',
  'Walk dogs at the animal shelter',
  'Send a card to a service member',
  'Tell someone why they are special to you',
  'Do yard work for a neighbor',
  'Volunteer at a soup kitchen',
  'Spend quality time with a loved one',
  'Volunteer at community garden',
] as const;
