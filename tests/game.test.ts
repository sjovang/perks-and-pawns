import { expect, test } from 'vitest';
import { initialBoard, moves, visibleSquares, type Board } from '../src/game';

const emptyBoard = (): Board => Array.from({ length: 8 }, () => Array(8).fill(null));

test('initial board has the standard starting arrangement', () => {
  const board = initialBoard();
  expect(board.flat().filter(Boolean)).toHaveLength(32);
  expect(board[0][4]).toEqual({ side: 'black', type: 'king' });
  expect(board[7][3]).toEqual({ side: 'white', type: 'queen' });
});

test('pawns move forward, capture diagonally and cannot jump blockers', () => {
  const board = initialBoard();
  expect(moves(board, 6, 4)).toEqual([[5, 4], [4, 4]]);
  board[5][4] = { side: 'black', type: 'pawn' };
  board[5][3] = { side: 'black', type: 'pawn' };
  expect(moves(board, 6, 4)).toEqual([[5, 3]]);
  expect(moves(board, 1, 0)).toEqual([[2, 0], [3, 0]]);
});

test('sliding pieces stop at friendly pieces and capture the first enemy', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'rook' };
  board[2][4] = { side: 'black', type: 'pawn' };
  board[4][5] = { side: 'white', type: 'pawn' };
  const destinations = moves(board, 4, 4).map(String);
  expect(destinations).toContain('2,4');
  expect(destinations).not.toContain('1,4');
  expect(destinations).not.toContain('4,5');
  expect(destinations).toContain('4,0');
});

test('knights jump over pieces and kings move only one square', () => {
  const board = initialBoard();
  expect(moves(board, 7, 1)).toEqual([[5, 0], [5, 2]]);
  const open = emptyBoard();
  open[4][4] = { side: 'white', type: 'king' };
  expect(moves(open, 4, 4)).toHaveLength(8);
});

test('fog reveals only squares adjacent to the active side', () => {
  const board = emptyBoard();
  board[7][0] = { side: 'white', type: 'rook' };
  board[0][7] = { side: 'black', type: 'rook' };
  expect([...visibleSquares(board, 'white')].sort()).toEqual(['6,0', '6,1', '7,0', '7,1']);
  expect([...visibleSquares(board, 'black')].sort()).toEqual(['0,6', '0,7', '1,6', '1,7']);
});
