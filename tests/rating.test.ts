import { describe, expect, it } from 'vitest';
import { expectedScore, kFactor, rate, rateGame, RATING_FLOOR } from '../server/rating';

describe('FIDE rating calculation', () => {
  it('converts rating differences with table 8.1.2 for the higher and lower rated player', () => {
    const cases: [difference: number, higher: number][] = [
      [0, 50], [3, 50], [4, 51], [91, 62], [92, 63], [197, 75], [198, 76], [344, 88], [345, 89], [391, 91], [392, 92],
    ];
    for (const [difference, higher] of cases) {
      expect(expectedScore(1800 + difference, 1800)).toBe(higher);
      expect(expectedScore(1800, 1800 + difference)).toBe(100 - higher);
    }
  });

  it('counts a difference over 400 as 400 only for players rated below 2650', () => {
    expect(expectedScore(2200, 1500)).toBe(92);
    expect(expectedScore(1500, 2200)).toBe(8);
    expect(expectedScore(2700, 2080)).toBe(99);
    expect(expectedScore(2080, 2700)).toBe(8);
    expect(expectedScore(2700, 1964)).toBe(100);
    expect(expectedScore(2700, 1965)).toBe(99);
  });

  it('uses K 40 for the first 30 games, then 20, and 10 once the rating has reached 2400', () => {
    expect(kFactor({ rating: 2450, games: 29, peak: 2450 })).toBe(40);
    expect(kFactor({ rating: 1500, games: 30, peak: 1500 })).toBe(20);
    expect(kFactor({ rating: 2399, games: 30, peak: 2399 })).toBe(20);
    expect(kFactor({ rating: 2380, games: 30, peak: 2400 })).toBe(10);
  });

  it('rounds each change to the nearest whole number, with 0.5 away from zero', () => {
    const established = { rating: 2000, games: 40, peak: 2000 };
    expect(rate(established, 1900, 1)).toMatchObject({ expected: 64, k: 20, after: 2007 });
    expect(rate(established, 1900, 0)).toMatchObject({ after: 1987 });
    const master = { rating: 2435, games: 40, peak: 2435 };
    expect(rate(master, 2400, 1)).toMatchObject({ expected: 55, k: 10, after: 2440 });
    expect(rate(master, 2400, 0)).toMatchObject({ after: 2429 });
    expect(rate(master, 2400, 0.5)).toMatchObject({ after: 2434 });
  });

  it('rates both players from their ratings before the game and never drops below the floor', () => {
    const newcomer = { rating: 1500, games: 0, peak: 1500 };
    expect(rateGame({ white: newcomer, black: newcomer }, 'black')).toEqual({
      white: { before: 1500, after: 1480, opponent: 1500, expected: 50, k: 40, score: 0 },
      black: { before: 1500, after: 1520, opponent: 1500, expected: 50, k: 40, score: 1 },
    });
    expect(rateGame({ white: newcomer, black: { ...newcomer, rating: 1600 } }, null)).toMatchObject({
      white: { expected: 36, after: 1506 }, black: { expected: 64, after: 1594 },
    });
    expect(rate({ rating: RATING_FLOOR + 3, games: 50, peak: 1500 }, RATING_FLOOR, 0).after).toBe(RATING_FLOOR);
  });
});
