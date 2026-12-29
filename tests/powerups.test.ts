import { expect, test } from 'vitest';
import { initialBoard, moves, type Board } from '../src/game';
import { applyPower, boardTargets, eligiblePowers, finishTurn, isPowerDue, matchPowerIds, powerOfferPool, powers, sample, squareFile, squareName, squareRank, targets, type PowerState } from '../src/powerups';

const state = (board: Board = initialBoard()): PowerState => ({ board, captured: [], reveal: new Set(), message: '' });
const empty = (): Board => Array.from({ length: 8 }, () => Array(8).fill(null));

test('draft samples distinct cards and excludes bans and unavailable powers', () => {
  expect(new Set(sample(powers, 5, () => 0)).size).toBe(5);
  const available = eligiblePowers(state(), 'white', ['recon', 'scout']);
  expect(available).not.toContain('recon');
  expect(available).not.toContain('scout');
  expect(available).not.toContain('sub');
  expect(available).toContain('expand');
});

test('the catalog has an even number of distinct cards', () => {
  const cards = new Set(powers.map(({ id }) => id));
  expect(cards.size).toBe(powers.length);
  expect(cards.size % 2, `Expected an even number of cards, found ${cards.size}`).toBe(0);
});

test('clear-board matches leave fog-only cards out of the draft and offers, and allow decoys on distant empty squares', () => {
  const clear = { ...state(), fogOfWar: false };
  const available = eligiblePowers(clear, 'white', []);
  const draftPool = matchPowerIds(false);
  for (const id of ['recon', 'scout', 'sentry', 'radar', 'watch', 'smoke', 'royal', 'crossroads']) {
    expect(draftPool).not.toContain(id);
    expect(available).not.toContain(id);
  }
  expect(available).toContain('decoy');
  expect(targets('decoy', state(), 'white').map(({ value }) => value)).not.toContain('2,4');
  expect(applyPower(clear, 'white', 'decoy', '2,4').board[2][4]).toMatchObject({ side: 'white', decoy: true });
});

test.each([4, 6, 8, 10])('power-ups are due after every %i completed moves per player', interval => {
  expect(isPowerDue(0, interval, 0)).toBe(false);
  expect(isPowerDue(interval - 1, interval, 0)).toBe(false);
  expect(isPowerDue(interval, interval, 0)).toBe(true);
  expect(isPowerDue(interval, interval, interval)).toBe(false);
  expect(isPowerDue(interval * 2, interval, interval)).toBe(true);
});

test('the last playable unused card survives a refill alongside a different unbanned choice', () => {
  const banned = ['radar', 'scout'] as const;
  const used = powers.filter(({ id }) => id !== 'radar' && id !== 'scout' && id !== 'expand').map(({ id }) => id);
  const board = state();
  const last = powerOfferPool(board, 'white', banned, used);
  expect(last.refreshed).toBe(true);
  expect(last.offered).toContain('expand');
  expect(new Set(last.offered).size).toBe(2);
  const fresh = powerOfferPool(board, 'black', banned, [...used, 'expand']);
  expect(fresh.refreshed).toBe(true);
  expect(new Set(fresh.offered).size).toBe(2);
  expect(fresh.offered).not.toContain('scout');
  expect(fresh.offered).not.toContain('radar');
});

test('fills just the missing slot with a tactical variant for a movable piece', () => {
  const board = empty();
  board[7][5] = { type: 'king', side: 'black' };
  board[6][0] = { type: 'rook', side: 'black' };
  board[7][7] = { type: 'king', side: 'white' };
  board[5][4] = { type: 'queen', side: 'white' };
  const clear = { ...state(board), fogOfWar: false };
  const { offered, refreshed } = powerOfferPool(clear, 'white', ['expand', 'decoy'], [], () => 0.99);
  expect(refreshed).toBe(true);
  expect(offered).toEqual(['fortify', 'queen-sentry']);
  expect(boardTargets(offered[1], clear, 'white')).toEqual([{ square: [5, 4], value: '5,4' }]);
  expect(() => applyPower(clear, 'white', offered[1], '7,7')).toThrow();
});

test('a power cannot take the place of the only legal move', () => {
  const board = empty();
  board[7][0] = { type: 'king', side: 'white' };
  board[6][2] = { type: 'king', side: 'black' };
  board[0][7] = { type: 'rook', side: 'black' };
  const original = state(board);
  expect(targets('decoy', original, 'white').some(target => target.value === '6,0')).toBe(false);
  expect(() => applyPower(original, 'white', 'decoy', '6,0')).toThrow();
  expect(board[6][0]).toBeNull();
});

test('a restored pawn replaces a fortified piece rather than capturing it', () => {
  const original = state();
  original.board[4][3] = { type: 'rook', side: 'black', fortified: true };
  original.captured.push({ side: 'white', square: [4, 3] });
  expect(applyPower(original, 'white', 'sub', '0').board[4][3]).toEqual({ type: 'pawn', side: 'white' });
});

test('repeated expansion preserves all pieces, captured squares, and overlapping reveals', () => {
  const original = state();
  original.captured.push({ side: 'white', square: [4, 3] });
  original.reveal = new Set(['0,0', '1,1']);
  const first = applyPower(original, 'white', 'expand');
  expect(first.board).toHaveLength(10);
  expect(first.reveal).toEqual(new Set(['1,1', '2,2']));
  expect(eligiblePowers(first, 'white', [])).toContain('expand');
  expect(eligiblePowers(first, 'white', ['expand'])).not.toContain('expand');
  first.board[0][0] = { side: 'white', type: 'rook', concealed: 1 };
  first.captured.push({ side: 'black', square: [9, 0] });
  first.reveal.add('0,0');
  const second = applyPower(first, 'white', 'expand');
  expect(second.board).toHaveLength(12);
  expect(second.board.slice(1, -1).map(rank => rank.slice(1, -1))).toEqual(first.board);
  expect(second.board.every(rank => rank.length === 12 && rank[0] === null && rank[11] === null)).toBe(true);
  expect([...second.board[0], ...second.board[11]]).toEqual(Array(24).fill(null));
  expect(second.captured).toEqual([{ side: 'white', square: [6, 5] }, { side: 'black', square: [10, 1] }]);
  expect(second.reveal).toEqual(new Set(['1,1', '2,2', '3,3']));
  expect(original.board).toHaveLength(8);
});

test.each([
  [8, ['-a9', 'i9', '-a-1', 'i-1']],
  [10, ['-b10', 'j10', '-b-2', 'j-2']],
] as const)('expansion names the new border without renaming squares on a %i-wide board', (previous, corners) => {
  const size = previous + 2;
  for (let row = 0; row < previous; row++) {
    for (let col = 0; col < previous; col++) {
      expect(squareName(size, row + 1, col + 1)).toBe(squareName(previous, row, col));
    }
  }
  expect([squareName(size, 0, 0), squareName(size, 0, size - 1), squareName(size, size - 1, 0), squareName(size, size - 1, size - 1)])
    .toEqual(corners);
});

test('ranks go straight from 1 to -1', () => {
  expect(Array.from({ length: 12 }, (_, row) => squareRank(12, row)))
    .toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, -1, -2]);
});

test('files stay distinct beyond the single-letter labels', () => {
  expect([squareFile(62, 0), squareFile(62, 1), squareFile(62, 52), squareFile(62, 53)])
    .toEqual(['-aa', '-z', 'z', 'aa']);
});

test('pawns retain both starting-rank double advances after two expansions', () => {
  const first = applyPower(state(), 'white', 'expand');
  const { board } = applyPower(first, 'black', 'expand');
  expect(moves(board, 8, 6)).toContainEqual([6, 6]);
  expect(moves(board, 3, 6)).toContainEqual([5, 6]);
  board[7][6] = board[8][6];
  board[8][6] = null;
  expect(moves(board, 7, 6)).not.toContainEqual([5, 6]);
});

test('Super Sub returns a pawn, records a replaced pawn, and cannot replace a king', () => {
  const board = empty();
  board[7][0] = { side: 'white', type: 'king' };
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
  board[7][0] = { side: 'white', type: 'king' };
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

test('Field Promotion turns only real pawns across the midpoint into knights', () => {
  const board: Board = Array.from({ length: 12 }, () => Array(12).fill(null));
  board[5][3] = { side: 'white', type: 'pawn', upgraded: true, fortified: true, ability: 'pawn-backstrike' };
  board[5][4] = { side: 'white', type: 'pawn', decoy: true };
  board[6][3] = { side: 'white', type: 'pawn' };
  board[5][5] = { side: 'black', type: 'pawn' };
  board[6][5] = { side: 'black', type: 'pawn', enPassantVulnerable: true };
  const original = state(board);
  expect(boardTargets('field-promotion', original, 'white')).toEqual([{ value: '5,3', square: [5, 3] }]);
  expect(boardTargets('field-promotion', original, 'black')).toEqual([{ value: '6,5', square: [6, 5] }]);
  expect(applyPower(original, 'white', 'field-promotion', '5,3').board[5][3])
    .toEqual({ side: 'white', type: 'knight', fortified: true });
  expect(applyPower(original, 'black', 'field-promotion', '6,5').board[6][5])
    .toEqual({ side: 'black', type: 'knight' });
  expect(() => applyPower(original, 'white', 'field-promotion', '6,3')).toThrow(/Invalid target/);
});

test('Sentry includes the extra straight squares of a bishop with Detour', () => {
  const board = empty();
  board[4][4] = { side: 'white', type: 'bishop' };
  const original = state(board);
  expect(applyPower(original, 'white', 'sentry', '4,4').reveal).not.toContain('4,5');
  const detour = applyPower(original, 'white', 'detour', '4,4');
  const sentry = applyPower(detour, 'white', 'sentry', '4,4').reveal;
  expect(sentry).toContain('4,5');
  expect(sentry).not.toContain('4,6');
});

test('Bank Shot and Backstrike target eligible pieces and extend Sentry reveals', () => {
  const board = empty();
  board[4][2] = { side: 'white', type: 'bishop' };
  board[4][4] = { side: 'white', type: 'pawn' };
  board[4][5] = { side: 'white', type: 'bishop', ability: 'bishop-detour' };
  board[4][6] = { side: 'white', type: 'pawn', decoy: true };
  board[4][7] = { side: 'black', type: 'pawn' };
  const position = state(board);
  for (const [id, target, attack] of [['bank-shot', '4,2', '0,2'], ['backstrike', '4,4', '5,3']] as const) {
    expect(eligiblePowers({ ...position, fogOfWar: false }, 'white', [])).toContain(id);
    expect(targets(id, position, 'white').map(({ value }) => value)).toEqual([target]);
    expect(applyPower(position, 'white', 'sentry', target).reveal).not.toContain(attack);
    const active = applyPower(position, 'white', id, target);
    expect(eligiblePowers(active, 'white', [])).not.toContain(id);
    expect(applyPower(active, 'white', 'sentry', target).reveal).toContain(attack);
  }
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
