import type { Side } from '../src/game';

/*
 * Elo ratings calculated as in the FIDE Rating Regulations (effective 1 March 2024, amended 1 October 2025):
 * https://handbook.fide.com/chapter/B022024. Every finished game is its own rating period.
 * New players start at 1500 like lichess.org (see migration 5), because FIDE's initial-rating procedure (8.2) needs
 * an established pool of rated players, and FIDE's 1400 list threshold (7.2.1) has no meaning with a fixed start.
 */

/** Ratings never fall below chess.com's floor, so a long losing run cannot produce a meaningless number. */
export const RATING_FLOOR = 100;

/** Table 8.1.2: the largest rating difference for each scoring probability of the higher-rated player, from .50 to .99. */
const probabilityLimits = [
  3, 10, 17, 25, 32, 39, 46, 53, 61, 68, 76, 83, 91, 98, 106, 113, 121, 129, 137, 145, 153, 162, 170, 179, 188,
  197, 206, 215, 225, 235, 245, 256, 267, 278, 290, 302, 315, 328, 344, 357, 374, 391, 411, 432, 456, 484, 517, 559, 619, 735,
];

/** Scoring probability PD in hundredths (table 8.1.2), counting differences over 400 as 400 for players rated below 2650 (8.3.1). */
export function expectedScore(rating: number, opponent: number): number {
  const gap = Math.abs(rating - opponent);
  const difference = rating < 2650 ? Math.min(gap, 400) : gap;
  const index = probabilityLimits.findIndex(limit => difference <= limit);
  const higher = index < 0 ? 100 : 50 + index;
  return rating >= opponent ? higher : 100 - higher;
}

export type RatingRecord = { rating: number; games: number; peak: number };

/**
 * Development coefficient K (8.3.3). The under-18 rule is not applied because no birth date is stored, and with one game
 * per rating period the K × n ≤ 700 cap never binds.
 */
export function kFactor({ games, peak }: RatingRecord): number {
  if (games < 30) return 40;
  return peak >= 2400 ? 10 : 20;
}

export type Score = 0 | 0.5 | 1;
export type RatingChange = { before: number; after: number; opponent: number; expected: number; k: number; score: Score };

/** K × (score − PD), rounded to the nearest whole number with 0.5 rounded away from zero (8.3.2, 8.3.4). */
export function rate(player: RatingRecord, opponent: number, score: Score): RatingChange {
  const expected = expectedScore(player.rating, opponent);
  const k = kFactor(player);
  const scaled = k * (score * 100 - expected);
  const change = Math.sign(scaled) * Math.round(Math.abs(scaled) / 100);
  return { before: player.rating, after: Math.max(RATING_FLOOR, player.rating + change), opponent, expected, k, score };
}

/** Both players' changes for one game, each calculated from the ratings both players held before it. */
export function rateGame(players: Record<Side, RatingRecord>, winner: Side | null): Record<Side, RatingChange> {
  const score = (side: Side): Score => winner === null ? 0.5 : winner === side ? 1 : 0;
  return {
    white: rate(players.white, players.black.rating, score('white')),
    black: rate(players.black, players.white.rating, score('black')),
  };
}
