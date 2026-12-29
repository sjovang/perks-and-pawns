import { describe, expect, it } from 'vitest';
import type { PlayerView } from '../server/store';
import { canAnimateLanding, matchFeedback, orientedIndex, pieceBadges, resizeBoardFocus, shortenedLanding, stepBoardFocus } from '../src/board-view';
import type { Piece, Square } from '../src/game';
import { finishTurn } from '../src/powerups';

describe('board navigation', () => {
  it('follows the screen direction for either seat and stays inside the expanded board', () => {
    expect(orientedIndex(0, 8, 'white')).toBe(0);
    expect(orientedIndex(0, 10, 'black')).toBe(9);
    expect(stepBoardFocus([6, 4], [-1, 0], 8, 'white')).toEqual([5, 4]);
    expect(stepBoardFocus([1, 4], [-1, 0], 8, 'black')).toEqual([2, 4]);
    expect(stepBoardFocus([0, 0], [0, 1], 10, 'black')).toEqual([0, 0]);
  });

  it('retains the same physical square inside the new expansion border', () => {
    expect(resizeBoardFocus([7, 0], 8, 8)).toEqual([7, 0]);
    expect(resizeBoardFocus([7, 0], 8, 10)).toEqual([8, 1]);
    expect(resizeBoardFocus([9, 0], 10, 8)).toEqual([7, 0]);
  });
});

describe('piece effect badges', () => {
  it('describe simultaneous owner effects with their actual remaining duration', () => {
    const rook: Piece = { side: 'white', type: 'rook', ability: 'long-march', fortified: true, concealed: 2, castleEligible: true };
    expect(pieceBadges(rook, 'black')).toEqual([]);
    expect(pieceBadges(rook, 'white').map(badge => badge.mark)).toEqual(['M', 'F', 'S']);
    finishTurn([[rook]], 'black');
    const remaining = pieceBadges(rook, 'white');
    expect(remaining.map(badge => badge.mark)).toEqual(['M', 'S']);
    expect(remaining[1].description).toContain('1 opposing move or until it moves');
  });

  it('shows a decoy countdown without mistaking a regular pawn for a perk', () => {
    expect(pieceBadges({ side: 'black', type: 'pawn', enPassantVulnerable: true }, 'black')).toEqual([]);
    expect(pieceBadges({ side: 'black', type: 'pawn', decoy: true, decoyTurns: 2 }, 'black')[0].description).toContain('2 opposing moves');
  });
});

describe('confirmed move feedback', () => {
  const move = { from: [7, 3] as Square, to: [4, 3] as Square, boardSize: 8 };
  const before = { size: 8, side: 'white' as const, moveCount: 0 };
  const moveView = (): Pick<PlayerView, 'side' | 'board' | 'moves'> => {
    const board = Array.from({ length: 8 }, () => Array<Piece | null>(8).fill(null));
    board[4][3] = { side: 'white', type: 'queen' };
    return { side: 'white', board, moves: [{ side: 'white', from: 'd1', to: 'd4' }] };
  };

  it('announces the true destination only for a changed landing', () => {
    expect(shortenedLanding(move, [2, 3])).toBe('Move stopped at d4.');
    expect(shortenedLanding(move, move.to)).toBe('');
  });

  it('animates the confirmed sprite, not a stale view, expanded board, or quick reply', () => {
    const latest = moveView();
    expect(canAnimateLanding(move, before, latest)).toBe(true);
    expect(canAnimateLanding(move, before, { ...latest, moves: [] })).toBe(false);
    expect(canAnimateLanding(move, before, { ...latest, moves: [{ ...latest.moves[0], to: 'd3' }] })).toBe(false);
    expect(canAnimateLanding(move, before, { ...latest, board: [...latest.board, [], []] })).toBe(false);
    expect(canAnimateLanding(move, before, { ...latest, moves: [...latest.moves, { side: 'black', from: null, to: null }] })).toBe(false);
    latest.board[4][3] = { side: 'black', type: 'rook' };
    expect(canAnimateLanding(move, before, latest)).toBe(false);
  });

  it('uses the captured square even if the attacker is hidden or lands elsewhere', () => {
    const next = { ...moveView(), powerLog: [], result: null };
    const previous = { ...next, moves: [] };
    expect(matchFeedback(previous, next).move).toBe('move');
    const capture = { ...next, moves: [{ side: 'black' as const, from: null, to: null, captureSquare: 'e4' }] };
    expect(matchFeedback(previous, capture)).toMatchObject({ move: 'capture', impact: { square: [4, 4], value: 1 } });
    expect(matchFeedback(previous, { ...capture, powerLog: [{ type: 'play', side: 'white', power: 'recon', afterMove: 1 }] }).impact).toBeUndefined();
    expect(matchFeedback(previous, { ...capture, powerLog: [{ type: 'pick', side: 'white', afterMove: 1 }] }).impact).toEqual({ square: [4, 4], value: 1 });
    expect(matchFeedback(null, capture).move).toBeUndefined();
    expect(matchFeedback(capture, capture).move).toBeUndefined();
  });

  it.each([
    ['pawn', 1], ['knight', 3], ['bishop', 3], ['rook', 5], ['queen', 9],
  ] as const)('scales the burst for a captured %s even if it was hidden before the move', (capturedType, value) => {
    const next = { ...moveView(), powerLog: [], result: null };
    const previous = { ...next, moves: [] };
    next.moves[0] = { ...next.moves[0], captureSquare: 'd4', capturedType };
    expect(matchFeedback(previous, next).impact).toEqual({ square: [4, 3], value });
  });

  it.each([
    ['white', 'win'],
    ['black', 'loss'],
    [null, 'draw'],
  ] as const)('cues the result for this seat once (%s)', (winner, cue) => {
    const previous = { ...moveView(), powerLog: [], result: null };
    const next = { ...previous, result: { winner, reason: winner ? 'checkmate' as const : 'agreement' as const } };
    expect(matchFeedback(previous, next).outcome).toBe(cue);
    expect(matchFeedback(next, next).outcome).toBeUndefined();
    expect(matchFeedback(null, next).outcome).toBeUndefined();
  });
});
