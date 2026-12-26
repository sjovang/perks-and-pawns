import { expect, test } from 'vitest';
import { initialBoard, moves, type Board } from '../src/game';
import { applyPower, boardTargets, eligiblePowers, finishTurn, isPowerDue, powers, sample, targets, type PowerState } from '../src/powerups';

const state = (board: Board = initialBoard()): PowerState => ({ board, captured: [], reveal: new Set(), message: '' });
const empty = (): Board => Array.from({ length: 8 }, () => Array(8).fill(null));

test('draft samples distinct cards and excludes bans and unavailable powers', () => {
  expect(new Set(sample(powers, 5, () => 0)).size).toBe(5);
  const available = eligiblePowers(state(), 'white', ['recon', 'scout']);
  expect(available).not.toContain('recon');
  expect(available).not.toContain('scout');
  expect(available).not.toContain('sub');
  expect(available).toContain('expand');
  expect(powers).toHaveLength(15);
});

test.each([6, 8, 10])('power-ups are due after every %i completed moves per player', interval => {
  expect(isPowerDue(0, interval, 0)).toBe(false);
  expect(isPowerDue(interval - 1, interval, 0)).toBe(false);
  expect(isPowerDue(interval, interval, 0)).toBe(true);
  expect(isPowerDue(interval, interval, interval)).toBe(false);
  expect(isPowerDue(interval * 2, interval, interval)).toBe(true);
});

test('expansion preserves pieces and shifts captured squares and reveal areas', () => {
  const original = state();
  original.captured.push({ side: 'white', square: [4, 3] });
  original.reveal.add('0,0');
  const result = applyPower(original, 'white', 'expand');
  expect(result.board).toHaveLength(10);
  expect(result.board[8][5]).toEqual(original.board[7][4]);
  expect(result.board[0].every(piece => piece === null)).toBe(true);
  expect(result.captured[0].square).toEqual([5, 4]);
  expect(result.reveal.has('1,1')).toBe(true);
  expect(eligiblePowers(result, 'white', [])).not.toContain('expand');
  expect(original.board).toHaveLength(8);
});

test('Super Sub returns a pawn, records a replaced pawn, and cannot replace a king', () => {
  const board = empty();
  board[4][3] = { side: 'black', type: 'pawn' };
  board[3][3] = { side: 'black', type: 'king' };
  const original = state(board);
  original.captured.push({ side: 'white', square: [4, 3] }, { side: 'white', square: [3, 3] });
  expect(targets('sub', original, 'white').map(target => target.value)).toEqual(['0']);
  const result = applyPower(original, 'white', 'sub', '0');
  expect(result.board[4][3]).toEqual({ side: 'white', type: 'pawn' });
  expect(result.captured).toContainEqual({ side: 'black', square: [4, 3] });
  expect(() => applyPower(original, 'white', 'sub', '1')).toThrow();
});

test('recon, scout, watch, sentry, and royal reveal the intended squares', () => {
  const board = empty();
  board[4][4] = { side: 'white', type: 'pawn' };
  board[2][2] = { side: 'black', type: 'king' };
  const original = state(board);
  expect(applyPower(original, 'white', 'recon').reveal.size).toBe(64);
  expect(applyPower(original, 'white', 'scout', '0,0').reveal.size).toBe(4);
  expect(applyPower(original, 'white', 'watch', '4,4').reveal.size).toBe(25);
  expect([...applyPower(original, 'white', 'sentry', '4,4').reveal].sort()).toEqual(['3,3', '3,5']);
  expect(applyPower(original, 'white', 'royal').reveal).toEqual(new Set(['1,1', '1,2', '1,3', '2,1', '2,2', '2,3', '3,1', '3,2', '3,3']));
});

test('radar counts a quadrant without changing visibility', () => {
  const original = state();
  const result = applyPower(original, 'white', 'radar', '0');
  expect(result.message).toBe('Radar: 8 enemy pieces in the northwest quadrant.');
  expect(result.reveal.size).toBe(0);
});

test('upgraded pawn advances and captures two squares, respecting blockers', () => {
  const board = empty();
  board[5][3] = { side: 'white', type: 'pawn' };
  board[3][5] = { side: 'black', type: 'rook' };
  const result = applyPower(state(board), 'white', 'upgrade', '5,3');
  expect(moves(result.board, 5, 3)).toContainEqual([3, 3]);
  expect(moves(result.board, 5, 3)).toContainEqual([3, 5]);
  result.board[4][4] = { side: 'white', type: 'pawn' };
  expect(moves(result.board, 5, 3)).not.toContainEqual([3, 5]);
});

test('temporary protection, smoke, and decoys expire at the proper turn', () => {
  const board = empty();
  board[6][4] = { side: 'white', type: 'pawn' };
  let result = applyPower(state(board), 'white', 'fortify', '6,4');
  result = applyPower(result, 'white', 'smoke', '6,4');
  result = applyPower(result, 'white', 'decoy', '5,4');
  finishTurn(result.board, 'white');
  expect(result.board[6][4]?.fortified).toBe(true);
  expect(result.board[6][4]?.concealed).toBe(2);
  finishTurn(result.board, 'black');
  expect(result.board[6][4]?.fortified).toBeUndefined();
  expect(result.board[6][4]?.concealed).toBe(1);
  expect(result.board[5][4]?.decoyTurns).toBe(1);
  finishTurn(result.board, 'black');
  expect(result.board[6][4]?.concealed).toBeUndefined();
  expect(result.board[5][4]).toBeNull();
});

test('movement powers apply to the selected eligible pieces', () => {
  const board = empty();
  board[4][4] = { side: 'white', type: 'knight' };
  board[7][0] = { side: 'white', type: 'rook' };
  board[6][0] = { side: 'white', type: 'pawn' };
  const leap = applyPower(state(board), 'white', 'leap', '4,4');
  expect(moves(leap.board, 4, 4)).toContainEqual([3, 4]);
  const march = applyPower(state(board), 'white', 'march', '7,0');
  expect(moves(march.board, 7, 0)).toContainEqual([5, 0]);
  const shift = applyPower(state(board), 'white', 'shift', '7,0');
  expect(moves(shift.board, 7, 0)).toContainEqual([6, 1]);
  expect(() => applyPower(state(board), 'white', 'leap', '7,0')).toThrow();
});

test('board targeting maps eligible pawns and captured pawn squares to their power values', () => {
  const board = empty();
  board[5][4] = { side: 'white', type: 'pawn' };
  board[5][5] = { side: 'white', type: 'pawn', upgraded: true };
  const original = state(board);
  original.captured.push({ side: 'white', square: [2, 4] }, { side: 'black', square: [1, 0] });
  expect(boardTargets('upgrade', original, 'white')).toEqual([{ square: [5, 4], value: '5,4' }]);
  expect(boardTargets('sub', original, 'white')).toEqual([{ square: [2, 4], value: '0' }]);
  expect(boardTargets('scout', original, 'white')).toHaveLength(64);
});

test.each([8, 10])('radar maps every square of a %i-square board to its quadrant', size => {
  const board: Board = Array.from({ length: size }, () => Array(size).fill(null));
  const options = boardTargets('radar', state(board), 'white');
  const value = (r: number, c: number) => options.find(option => option.square[0] === r && option.square[1] === c)?.value;
  expect(options).toHaveLength(size * size);
  expect([value(0, 0), value(0, size - 1), value(size - 1, 0), value(size - 1, size - 1)]).toEqual(['0', '1', '2', '3']);
});
