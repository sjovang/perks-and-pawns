import { describe, expect, it } from 'vitest';
import { initialBoard, type Board } from '../src/game';
import { estimateInitiative } from '../src/initiative';

const estimate = (board: Board) => estimateInitiative({ board, fogOfWar: false });

describe('initiative estimate', () => {
  it('starts even and gives the white and black sides opposite signs', () => {
    const board = initialBoard();
    expect(estimate(board)).toBe(0);
    board[1][0] = null;
    expect(estimate(board)).toBe(-1);
    board[6][0] = null;
    board[6][1] = null;
    expect(estimate(board)).toBe(1);
  });

  it('rewards central development without changing material and caps large leads', () => {
    const board = initialBoard();
    board[4][4] = board[6][4];
    board[6][4] = null;
    expect(estimate(board)).toBe(-0.2);
    board[0][3] = null;
    expect(estimate(board)).toBe(-5);
    board[7][3] = null;
    board[7][0] = null;
    board[7][1] = null;
    expect(estimate(board)).toBe(5);
  });

  it('ignores private perk flags and does not estimate a fogged board', () => {
    const board = initialBoard();
    board[4][4] = { side: 'black', type: 'pawn', decoy: true };
    const score = estimate(board);
    board[4][4] = { side: 'black', type: 'pawn' };
    expect(estimate(board)).toBe(score);
    expect(estimateInitiative({ board, fogOfWar: true })).toBeNull();
  });
});
