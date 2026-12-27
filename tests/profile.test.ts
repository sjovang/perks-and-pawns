import { describe, expect, it } from 'vitest';
import { gameScore, recordSummary } from '../src/profile';

describe('profile history', () => {
  it('scores finished games from the player’s side', () => {
    expect(gameScore({ side: 'black', result: { winner: 'black', reason: 'checkmate' } })).toEqual({ outcome: 'Win', score: '1–0', reason: 'Checkmate' });
    expect(gameScore({ side: 'white', result: { winner: 'black', reason: 'concession' } })).toEqual({ outcome: 'Loss', score: '0–1', reason: 'Concession' });
    expect(gameScore({ side: 'black', result: { winner: null, reason: 'fifty-move' } })).toEqual({ outcome: 'Draw', score: '½–½', reason: '50-move rule' });
  });

  it('summarizes finished games with singular and plural counts', () => {
    expect(recordSummary({ played: 0, wins: 0, draws: 0, losses: 0 })).toBe('No finished games yet.');
    expect(recordSummary({ played: 1, wins: 1, draws: 0, losses: 0 })).toBe('1 finished game: 1 win, 0 draws, 0 losses.');
    expect(recordSummary({ played: 4, wins: 2, draws: 1, losses: 1 })).toBe('4 finished games: 2 wins, 1 draw, 1 loss.');
  });
});
