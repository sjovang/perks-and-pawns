import { expect, test } from 'vitest';
import { applyResolvedMove, chess960BackRank, completeMove, hiddenAttacks, isChess960BackRank, hiddenAttackTargets, hiddenThreats, inCheck, initialBoard, legalMoves, moveOptions, moves, resolveMove, visibleSquares, type Board, type PieceType, type Side, type Square } from '../src/game';

const emptyBoard = (): Board => Array.from({ length: 8 }, () => Array(8).fill(null));

test('Long March resolves a fog overshoot beyond one friendly blocker, not an enemy or second friend', () => {
  const board = emptyBoard();
  board[7][0] = { type: 'rook', side: 'white', ability: 'long-march' };
  board[5][0] = { type: 'pawn', side: 'white' };
  board[2][0] = { type: 'bishop', side: 'black' };
  expect(resolveMove(board, [7, 0], [0, 0])).toEqual([2, 0]);
  expect(resolveMove(board, [7, 0], [2, 0])).toEqual([2, 0]);
  board[2][0].fortified = true;
  expect(resolveMove(board, [7, 0], [0, 0])).toEqual([3, 0]);
  board[4][0] = { type: 'pawn', side: 'white' };
  expect(resolveMove(board, [7, 0], [0, 0])).toBeNull();
});

test('initial board has the standard starting arrangement', () => {
  const board = initialBoard();
  expect(board.flat().filter(Boolean)).toHaveLength(32);
  expect(board[0][4]).toEqual({ side: 'black', type: 'king', castleEligible: true });
  expect(board[7][3]).toEqual({ side: 'white', type: 'queen' });
});

test('Chess960 randomizer draws all 960 legal back ranks uniformly, mirrored for both sides', () => {
  // Every random-draw path: bishop on each colour, queen, then two knights; rook-king-rook fill the rest.
  const sizes = [4, 4, 6, 5, 4];
  let paths: number[][] = [[]];
  for (const size of sizes) paths = paths.flatMap(path => Array.from({ length: size }, (_, i) => [...path, i]));
  const counts = new Map<string, number>();
  for (const path of paths) {
    let call = 0;
    const rank = chess960BackRank(() => (path[call] + 0.5) / sizes[call++]);
    expect(isChess960BackRank(rank)).toBe(true);
    counts.set(rank.join(), (counts.get(rank.join()) ?? 0) + 1);
  }
  expect(counts.size).toBe(960);
  expect(new Set(counts.values())).toEqual(new Set([2]));
  const board = initialBoard(chess960BackRank());
  expect(board[0].map(piece => piece?.type)).toEqual(board[7].map(piece => piece?.type));
  expect(board.flat().filter(piece => piece?.castleEligible)).toHaveLength(6);
});

test('Chess960 placement check rejects same-coloured bishops and a king outside its rooks', () => {
  expect(isChess960BackRank(['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'])).toBe(true);
  expect(isChess960BackRank(['bishop', 'bishop', 'rook', 'king', 'rook', 'queen', 'knight', 'knight'])).toBe(true);
  expect(isChess960BackRank(['bishop', 'rook', 'bishop', 'king', 'rook', 'queen', 'knight', 'knight'])).toBe(false);
  expect(isChess960BackRank(['king', 'rook', 'bishop', 'bishop', 'rook', 'queen', 'knight', 'knight'])).toBe(false);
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

test('Bank Shot reflects once at the expanded board edge and can give check', () => {
  const board: Board = Array.from({ length: 10 }, () => Array(10).fill(null));
  board[4][2] = { side: 'white', type: 'bishop', ability: 'bishop-bank' };
  expect(legalMoves(board, 4, 2)).toEqual(expect.arrayContaining([[3, 1], [2, 0], [1, 1], [0, 2]]));
  expect(legalMoves(board, 4, 2)).not.toContainEqual([2, 2]); // No bounce at the original edge.
  expect(legalMoves(board, 4, 2)).not.toContainEqual([1, 3]); // No second bounce.
  board[0][2] = { side: 'black', type: 'king' };
  expect(inCheck(board, 'black')).toBe(true);
  board[2][0] = { side: 'white', type: 'pawn' };
  expect(legalMoves(board, 4, 2)).not.toContainEqual([1, 1]);
  expect(inCheck(board, 'black')).toBe(false);
});

test('Bank Shot fog overshoots follow the previewed path and stop at a hidden blocker', () => {
  const board = emptyBoard();
  board[0][3] = { side: 'white', type: 'bishop', ability: 'bishop-bank' };
  const from: Square = [0, 3], to: Square = [7, 4];
  expect(legalMoves(board, ...from).filter(([r, c]) => r === to[0] && c === to[1])).toEqual([to]);
  board[2][1] = { side: 'black', type: 'rook' }; // Revealed left route is not offered for this destination.
  board[5][6] = { side: 'black', type: 'pawn' }; // Hidden on the right route, after the bounce.
  const reveal = new Set(['2,1']);
  expect(resolveMove(board, from, to, reveal)).toEqual([5, 6]);
  board[5][6].fortified = true;
  expect(resolveMove(board, from, to, reveal)).toEqual([4, 7]);
});

test.each<Side>(['white', 'black'])('Backstrike lets %s capture backward without promoting at home', side => {
  const board = emptyBoard();
  const opponent = side === 'white' ? 'black' : 'white';
  const home = side === 'white' ? 7 : 0, forward = side === 'white' ? -1 : 1;
  const row = home + forward;
  board[row][4] = { side, type: 'pawn', upgraded: true, ability: 'pawn-backstrike' };
  board[row][5] = { side: opponent, type: 'pawn', enPassantVulnerable: true };
  board[home][3] = { side: opponent, type: 'king' };
  expect(inCheck(board, opponent)).toBe(true);
  board[home][3] = { side: opponent, type: 'rook', concealed: 1 };
  board[home][4] = { side: opponent, type: 'rook' };
  const options = moveOptions(board, row, 4);
  expect(options).toEqual(expect.arrayContaining([[home, 3], [row + forward, 5], [row + 2 * forward, 4]]));
  expect(options).not.toContainEqual([home, 4]);
  expect(options).not.toContainEqual([home, 5]);
  board[home][5] = { side: opponent, type: 'rook', fortified: true };
  expect(legalMoves(board, row, 4)).not.toContainEqual([home, 5]);
  expect(completeMove(board, { from: [row, 4], to: [home, 3] }).capture?.square).toEqual([home, 3]);
  expect(board[home][3]).toEqual({ side, type: 'pawn', upgraded: true });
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

test.each<{ type: PieceType; square: Square }>([
  { type: 'rook', square: [0, 4] },
  { type: 'bishop', square: [0, 0] },
  { type: 'queen', square: [4, 0] },
  { type: 'knight', square: [2, 3] },
])('marks a friendly piece attacked by a hidden $type', ({ type, square: [r, c] }) => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'pawn' };
  board[r][c] = { side: 'black', type };
  expect([...hiddenThreats(board, 'white')]).toEqual(['4,4']);
});

test('hidden sliding threats stop at blockers on either side', () => {
  const board = emptyBoard();
  board[7][0] = { side: 'white', type: 'king' };
  board[0][0] = { side: 'black', type: 'rook' };
  board[3][0] = { side: 'black', type: 'pawn' };
  expect([...hiddenThreats(board, 'white')]).toEqual([]);
  board[3][0] = { side: 'white', type: 'pawn' };
  expect([...hiddenThreats(board, 'white')]).toEqual(['3,0']);
  board[3][0] = null;
  expect([...hiddenThreats(board, 'white')]).toEqual(['7,0']);
});

test('does not warn about visible attackers, including adjacent pawn captures', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'rook' };
  board[3][3] = { side: 'black', type: 'pawn' };
  board[4][3] = { side: 'black', type: 'queen' };
  expect([...hiddenThreats(board, 'white')]).toEqual([]);
  board[2][3] = { side: 'white', type: 'bishop' };
  board[1][4] = { side: 'black', type: 'knight' };
  expect([...hiddenThreats(board, 'white')]).toEqual([]);
});

test.each<Side>(['white', 'black'])('warns only for the active %s side and deduplicates attackers', side => {
  const board = emptyBoard();
  const opponent = side === 'white' ? 'black' : 'white';
  board[4][4] = { side, type: 'rook' };
  board[0][4] = { side: opponent, type: 'rook' };
  board[0][0] = { side: opponent, type: 'bishop' };
  expect([...hiddenThreats(board, side)]).toEqual(['4,4']);
  expect([...hiddenThreats(board, opponent)]).toEqual(['0,4']);
});

test.each<{ type: PieceType; from: Square; blocker: Square; requested: Square }>([
  { type: 'queen', from: [0, 3], blocker: [3, 6], requested: [4, 7] },
  { type: 'bishop', from: [0, 3], blocker: [3, 6], requested: [4, 7] },
  { type: 'rook', from: [0, 0], blocker: [3, 0], requested: [7, 0] },
])('$type previews ignore hidden enemies and attempted moves capture the first blocker', ({ type, from, blocker, requested }) => {
  const board = emptyBoard();
  board[from[0]][from[1]] = { side: 'black', type };
  const emptyOptions = moveOptions(board, ...from);
  board[blocker[0]][blocker[1]] = { side: 'white', type: 'queen' };
  board[requested[0]][requested[1]] = { side: 'white', type: 'rook' };
  const before = structuredClone(board);
  expect(moveOptions(board, ...from)).toEqual(emptyOptions);
  expect(moveOptions(board, ...from)).toContainEqual(requested);
  expect(resolveMove(board, from, requested)).toEqual(blocker);
  expect(board).toEqual(before);
});

test('move options respect friendly and visible enemy blockers', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'rook' };
  board[4][5] = { side: 'black', type: 'pawn' };
  board[3][4] = { side: 'white', type: 'pawn' };
  expect(moveOptions(board, 4, 4)).toContainEqual([4, 5]);
  expect(moveOptions(board, 4, 4)).not.toContainEqual([4, 6]);
  expect(moveOptions(board, 4, 4)).not.toContainEqual([2, 4]);
  expect(resolveMove(board, [4, 4], [4, 6])).toBeNull();
  expect(resolveMove(board, [4, 4], [2, 4])).toBeNull();
});

test('knights can land on unseen enemies without revealing them in the preview', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'knight' };
  const emptyOptions = moveOptions(board, 4, 4);
  board[2][3] = { side: 'black', type: 'queen' };
  expect(moveOptions(board, 4, 4)).toEqual(emptyOptions);
  expect(resolveMove(board, [4, 4], [2, 3])).toEqual([2, 3]);
});

test.each<Side>(['white', 'black'])('a %s pawn stops before an unseen forward blocker and does not capture it', side => {
  const board = emptyBoard();
  const row = side === 'white' ? 6 : 1;
  const direction = side === 'white' ? -1 : 1;
  const opponent = side === 'white' ? 'black' : 'white';
  board[row][4] = { side, type: 'pawn' };
  const emptyOptions = moveOptions(board, row, 4);
  board[row + direction * 2][4] = { side: opponent, type: 'queen' };
  expect(moveOptions(board, row, 4)).toEqual(emptyOptions);
  expect(resolveMove(board, [row, 4], [row + direction * 2, 4])).toEqual([row + direction, 4]);
  board[row + direction][4] = { side: opponent, type: 'pawn' };
  expect(resolveMove(board, [row, 4], [row + direction * 2, 4])).toBeNull();
  expect(resolveMove(board, [row, 4], [row + direction, 4])).toBeNull();
});

test('invalid movement geometry and empty source squares do not resolve to a move', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'rook' };
  expect(resolveMove(board, [4, 4], [3, 3])).toBeNull();
  expect(resolveMove(board, [4, 4], [4, 4])).toBeNull();
  expect(resolveMove(board, [0, 0], [0, 1])).toBeNull();
});

test('the hidden bishop on b5 prevents the king from escaping e8 to d7', () => {
  const board = initialBoard();
  board[1][3] = null;
  board[3][1] = { side: 'white', type: 'bishop' };
  expect(visibleSquares(board, 'black').has('3,1')).toBe(false);
  expect(inCheck(board, 'black')).toBe(true);
  expect(legalMoves(board, 0, 4)).toEqual([]);
  expect(moveOptions(board, 0, 4)).toEqual([]);
  expect(resolveMove(board, [0, 4], [1, 3])).toBeNull();
  expect(legalMoves(board, 1, 2)).toEqual([[2, 2]]);
});

test('kings cannot move into pawn attacks or next to the opposing king', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'king' };
  board[2][3] = { side: 'black', type: 'pawn' };
  expect(legalMoves(board, 4, 4)).not.toContainEqual([3, 4]);
  expect(legalMoves(board, 4, 4)).toContainEqual([3, 3]);
  board[2][5] = { side: 'black', type: 'king' };
  expect(legalMoves(board, 4, 4)).not.toContainEqual([3, 5]);
  board[3][4] = { side: 'black', type: 'king' };
  expect(resolveMove(board, [4, 4], [3, 4])).toBeNull();
});

test('a pinned piece cannot expose its king, but can remain on the blocking line', () => {
  const board = emptyBoard();
  board[7][4] = { side: 'white', type: 'king' };
  board[6][4] = { side: 'white', type: 'rook' };
  board[0][4] = { side: 'black', type: 'rook' };
  expect(inCheck(board, 'white')).toBe(false);
  expect(legalMoves(board, 6, 4)).not.toContainEqual([6, 5]);
  expect(moveOptions(board, 6, 4)).not.toContainEqual([6, 5]);
  expect(resolveMove(board, [6, 4], [6, 5])).toBeNull();
  expect(legalMoves(board, 6, 4)).toContainEqual([5, 4]);
});

test('a pinned knight still attacks squares the opposing king might enter', () => {
  const board = emptyBoard();
  board[0][4] = { side: 'black', type: 'king' };
  board[1][4] = { side: 'black', type: 'knight' };
  board[7][4] = { side: 'white', type: 'rook' };
  board[4][3] = { side: 'white', type: 'king' };
  expect(legalMoves(board, 1, 4)).toEqual([]);
  expect(legalMoves(board, 4, 3)).not.toContainEqual([3, 3]);
  expect(legalMoves(board, 4, 3)).toContainEqual([3, 2]);
});

test('double check requires a king move, and checking pieces cannot capture the king', () => {
  const board = emptyBoard();
  board[0][7] = { side: 'black', type: 'king' };
  board[0][4] = { side: 'black', type: 'rook' };
  board[4][1] = { side: 'black', type: 'bishop' };
  board[7][4] = { side: 'white', type: 'king' };
  board[6][0] = { side: 'white', type: 'rook' };
  expect(inCheck(board, 'white')).toBe(true);
  expect(legalMoves(board, 6, 0)).toEqual([]);
  expect(legalMoves(board, 7, 4).map(String).sort()).toEqual(['6,5', '7,3', '7,5']);
  expect(applyResolvedMove(board, [0, 4], [7, 4])).toBeNull();
  expect(board[7][4]?.type).toBe('king');
});

test('a move made while in check must block, capture, or evade the attacker', () => {
  const board = emptyBoard();
  board[7][4] = { side: 'white', type: 'king' };
  board[6][3] = { side: 'white', type: 'bishop' };
  board[0][4] = { side: 'black', type: 'rook' };
  expect(inCheck(board, 'white')).toBe(true);
  expect(legalMoves(board, 6, 3)).toEqual([[5, 4]]);
  expect(resolveMove(board, [6, 3], [5, 2])).toBeNull();
});

test('king safety uses the actual landing square of a fog-shortened move', () => {
  const board = emptyBoard();
  board[7][4] = { side: 'white', type: 'king' };
  board[6][3] = { side: 'white', type: 'bishop' };
  board[0][4] = { side: 'black', type: 'rook' };
  board[4][5] = { side: 'black', type: 'queen' };
  expect(resolveMove(board, [6, 3], [3, 6])).toBeNull();
  expect(resolveMove(board, [6, 3], [5, 4])).toEqual([5, 4]);
});

test.each<PieceType>(['king', 'queen'])('the bishop on b5 marks an unseen %s on d7 without exposing its identity', type => {
  const board = emptyBoard();
  board[3][1] = { side: 'white', type: 'bishop' };
  board[1][3] = { side: 'black', type };
  expect(visibleSquares(board, 'white').has('1,3')).toBe(false);
  expect([...hiddenAttacks(board, 'white')]).toEqual(['3,1']);
  expect([...hiddenAttackTargets(board, 'white')]).toEqual(['1,3']);
  expect([...hiddenAttackTargets(board, 'white', new Set(['1,3']))]).toEqual([]);
  board[2][2] = { side: 'black', type: 'pawn' };
  expect([...hiddenAttacks(board, 'white')]).toEqual([]);
  expect([...hiddenAttackTargets(board, 'white')]).toEqual([]);
});

test('castling consumes movement effects on the rook as well as its rights', () => {
  const source = initialBoard(), board = emptyBoard();
  board[7][4] = source[7][4];
  board[7][7] = { ...source[7][7]!, ability: 'long-march', concealed: 2 };
  expect(applyResolvedMove(board, [7, 4], [7, 6])?.rook).not.toBeNull();
  expect(board[7][5]).toEqual({ side: 'white', type: 'rook' });
});

test('a concealed en passant target is marked on its actual square and can be captured', () => {
  const board = emptyBoard();
  board[3][4] = { side: 'white', type: 'pawn' };
  board[3][5] = { side: 'black', type: 'pawn', concealed: 1, enPassantVulnerable: true };
  expect([...hiddenAttackTargets(board, 'white')]).toEqual(['3,5']);
  expect([...hiddenAttacks(board, 'white')]).toEqual(['3,4']);
  expect(moveOptions(board, 3, 4)).toContainEqual([2, 5]);
  expect(applyResolvedMove(board, [3, 4], [2, 5])?.capture?.square).toEqual([3, 5]);
});

test('a reveal power exposes concealed pieces without leaving hidden-threat markers', () => {
  const board = emptyBoard();
  board[4][4] = { side: 'white', type: 'rook' };
  board[4][5] = { side: 'black', type: 'rook', concealed: 2 };
  const reveal = new Set(['4,5']);
  expect([...hiddenAttackTargets(board, 'white')]).toEqual(['4,5']);
  expect([...hiddenAttackTargets(board, 'white', reveal)]).toEqual([]);
  expect([...hiddenThreats(board, 'white')]).toEqual(['4,4']);
  expect([...hiddenThreats(board, 'white', reveal)]).toEqual([]);
  expect(moveOptions(board, 4, 4, reveal)).not.toContainEqual([4, 6]);
});

test.each<Side>(['white', 'black'])('%s can capture en passant immediately, including capture square', side => {
  const board = emptyBoard();
  const opponent = side === 'white' ? 'black' : 'white';
  const row = side === 'white' ? 3 : 4;
  const direction = side === 'white' ? -1 : 1;
  board[row][4] = { side, type: 'pawn', upgraded: true };
  board[row + 2 * direction][5] = { side: opponent, type: 'pawn' };
  expect(applyResolvedMove(board, [row + 2 * direction, 5], [row, 5])).not.toBeNull();
  expect(resolveMove(board, [row, 4], [row + direction, 5])).toEqual([row + direction, 5]);
  const result = applyResolvedMove(board, [row, 4], [row + direction, 5]);
  expect(result?.capture).toEqual({ piece: { side: opponent, type: 'pawn', enPassantVulnerable: true }, square: [row, 5] });
  expect(board[row][5]).toBeNull();
  expect(board[row + direction][5]).toMatchObject({ side, upgraded: true });
});

test('en passant expires after any other move and never follows a single pawn step', () => {
  const board = emptyBoard();
  board[3][4] = { side: 'white', type: 'pawn' };
  board[1][5] = { side: 'black', type: 'pawn' };
  board[7][0] = { side: 'white', type: 'rook' };
  applyResolvedMove(board, [1, 5], [3, 5]);
  expect(legalMoves(board, 3, 4)).toContainEqual([2, 5]);
  applyResolvedMove(board, [7, 0], [6, 0]);
  expect(legalMoves(board, 3, 4)).not.toContainEqual([2, 5]);
  board[2][6] = { side: 'black', type: 'pawn' };
  applyResolvedMove(board, [2, 6], [3, 6]);
  board[3][4] = null;
  board[3][5] = { side: 'white', type: 'pawn' };
  expect(legalMoves(board, 3, 5)).not.toContainEqual([2, 6]);
});

test('en passant cannot expose the king, or capture a fortified pawn', () => {
  const board = emptyBoard();
  board[3][0] = { side: 'white', type: 'king' };
  board[3][4] = { side: 'white', type: 'pawn' };
  board[3][7] = { side: 'black', type: 'rook' };
  board[1][5] = { side: 'black', type: 'pawn' };
  applyResolvedMove(board, [1, 5], [3, 5]);
  expect(moves(board, 3, 4)).toContainEqual([2, 5]);
  expect(legalMoves(board, 3, 4)).not.toContainEqual([2, 5]);
  expect(resolveMove(board, [3, 4], [2, 5])).toBeNull();
  expect(applyResolvedMove(board, [3, 4], [2, 5])).toBeNull();
  board[3][7] = null;
  board[3][5]!.fortified = true;
  expect(moves(board, 3, 4)).not.toContainEqual([2, 5]);
});

test('en passant can remove a checking pawn even though the capturing pawn lands elsewhere', () => {
  const board = emptyBoard();
  board[0][0] = { side: 'black', type: 'king' };
  board[4][4] = { side: 'white', type: 'king' };
  board[3][4] = { side: 'white', type: 'pawn' };
  board[1][3] = { side: 'black', type: 'pawn' };
  expect(applyResolvedMove(board, [1, 3], [3, 3])).not.toBeNull();
  expect(inCheck(board, 'white')).toBe(true);
  expect(legalMoves(board, 3, 4)).toEqual([[2, 3]]);
  expect(applyResolvedMove(board, [3, 4], [2, 3])?.capture?.square).toEqual([3, 3]);
  expect(inCheck(board, 'white')).toBe(false);
});

test.each<Side>(['white', 'black'])('%s castles on either side and moves the original rook', side => {
  for (const [rookCol, target, rookTarget] of [[0, 2, 3], [7, 6, 5]]) {
    const source = initialBoard();
    const row = side === 'white' ? 7 : 0;
    const board = emptyBoard();
    board[row][4] = source[row][4];
    board[row][rookCol] = source[row][rookCol];
    expect(legalMoves(board, row, 4)).toContainEqual([row, target]);
    expect(resolveMove(board, [row, 4], [row, target])).toEqual([row, target]);
    const result = applyResolvedMove(board, [row, 4], [row, target]);
    expect(result?.rook).toEqual({ from: [row, rookCol], to: [row, rookTarget] });
    expect(board[row][target]).toEqual({ side, type: 'king' });
    expect(board[row][rookTarget]).toEqual({ side, type: 'rook' });
    expect(board[row][rookCol]).toBeNull();
  }
});

test.each<[string, (PieceType | null)[], number, number, number, number]>([
  ['king on b takes the queenside rook to c/d', [ 'rook', 'king', null, null, null, null, 'rook', null], 1, 0, 2, 3],
  ['king on b crosses the board to g/f', ['rook', 'king', null, null, null, null, 'rook', null], 1, 6, 6, 5],
  ['king already on g only moves the rook', [null, 'rook', null, null, null, null, 'king', 'rook'], 6, 7, 6, 5],
  ['king and rook swap squares', [null, null, null, null, null, 'king', 'rook', null], 5, 6, 6, 5],
  ['rook on d stays while the king goes to c', [null, null, null, 'rook', 'king', null, null, 'rook'], 4, 3, 2, 3],
])('Chess960 castling: %s', (_, rank, kingCol, rookCol, kingTo, rookTo) => {
  const board = emptyBoard();
  rank.forEach((type, c) => { if (type) board[7][c] = { side: 'white', type, castleEligible: true }; });
  expect(legalMoves(board, 7, kingCol)).toContainEqual([7, rookCol]);
  expect(resolveMove(board, [7, kingCol], [7, rookCol])).toEqual([7, rookCol]);
  const result = applyResolvedMove(board, [7, kingCol], [7, rookCol]);
  expect(result).toMatchObject({ to: [7, kingTo], rook: { from: [7, rookCol], to: [7, rookTo] }, capture: null });
  expect(board[7][kingTo]).toEqual({ side: 'white', type: 'king' });
  expect(board[7][rookTo]).toEqual({ side: 'white', type: 'rook' });
  expect(board[7].filter(Boolean)).toHaveLength(rank.filter(Boolean).length);
});

test('Chess960 castling needs clear destination squares and a king path free of attacks', () => {
  const setup = () => {
    const board = emptyBoard();
    board[7][1] = { side: 'white', type: 'king', castleEligible: true };
    board[7][7] = { side: 'white', type: 'rook', castleEligible: true };
    return board;
  };
  expect(legalMoves(setup(), 7, 1)).toContainEqual([7, 7]);
  const blocked = setup();
  blocked[7][6] = { side: 'white', type: 'knight' };
  expect(legalMoves(blocked, 7, 1)).not.toContainEqual([7, 7]);
  const attacked = setup();
  attacked[0][3] = { side: 'black', type: 'rook' };
  expect(legalMoves(attacked, 7, 1)).not.toContainEqual([7, 7]);
  expect(applyResolvedMove(attacked, [7, 1], [7, 7])).toBeNull();
});

test('castling is blocked by pieces and lost permanently after moving king or rook', () => {
  for (const movingCol of [4, 7]) {
    const initial = initialBoard(), board = emptyBoard();
    board[7][4] = initial[7][4];
    board[7][7] = initial[7][7];
    board[7][5] = { side: 'white', type: 'knight' };
    expect(legalMoves(board, 7, 4)).not.toContainEqual([7, 6]);
    board[7][5] = null;
    applyResolvedMove(board, [7, movingCol], [6, movingCol]);
    applyResolvedMove(board, [6, movingCol], [7, movingCol]);
    expect(legalMoves(board, 7, 4)).not.toContainEqual([7, 6]);
  }
  const initial = initialBoard(), board = emptyBoard();
  board[7][4] = initial[7][4];
  board[7][7] = { side: 'white', type: 'rook' };
  expect(legalMoves(board, 7, 4)).not.toContainEqual([7, 6]);
});

test.each([4, 5, 6])('castling is forbidden when king square or transit square %i is attacked', attackedCol => {
  const source = initialBoard(), board = emptyBoard();
  board[7][4] = source[7][4];
  board[7][7] = source[7][7];
  board[0][attackedCol] = { side: 'black', type: 'rook' };
  expect(legalMoves(board, 7, 4)).not.toContainEqual([7, 6]);
  expect(resolveMove(board, [7, 4], [7, 6])).toBeNull();
});

test('castling detects pawn attacks on empty transit squares and hidden blockers', () => {
  const source = initialBoard(), board = emptyBoard();
  board[7][4] = source[7][4];
  board[7][7] = source[7][7];
  board[6][4] = { side: 'black', type: 'pawn' };
  expect(legalMoves(board, 7, 4)).not.toContainEqual([7, 6]);
  board[6][4] = null;
  board[7][6] = { side: 'black', type: 'knight', concealed: 1 };
  expect(resolveMove(board, [7, 4], [7, 6])).toBeNull();
});

test('queenside castling requires b1 to be empty but not safe from attack', () => {
  const source = initialBoard(), board = emptyBoard();
  board[7][4] = source[7][4];
  board[7][0] = source[7][0];
  board[0][4] = source[0][4];
  board[0][1] = { side: 'black', type: 'rook' };
  board[7][1] = source[7][1];
  expect(legalMoves(board, 7, 4)).not.toContainEqual([7, 2]);
  board[7][1] = null;
  expect(applyResolvedMove(board, [7, 4], [7, 2])?.rook).toEqual({ from: [7, 0], to: [7, 3] });
});

test('castling and en passant survive board expansion and metadata cloning', () => {
  const original = initialBoard();
  const board: Board = Array.from({ length: 10 }, () => Array(10).fill(null));
  board[8][5] = { ...original[7][4]! };
  board[8][8] = { ...original[7][7]! };
  expect(applyResolvedMove(board, [8, 5], [8, 7])?.rook).toEqual({ from: [8, 8], to: [8, 6] });
  board[4][3] = { side: 'white', type: 'pawn' };
  board[2][4] = { side: 'black', type: 'pawn' };
  applyResolvedMove(board, [2, 4], [4, 4]);
  const clone = structuredClone(board);
  expect(applyResolvedMove(clone, [4, 3], [3, 4])?.capture?.square).toEqual([4, 4]);
});

test('en passant remains available if expansion occurs between the two moves', () => {
  const board = emptyBoard();
  board[3][4] = { side: 'white', type: 'pawn' };
  board[1][5] = { side: 'black', type: 'pawn' };
  applyResolvedMove(board, [1, 5], [3, 5]);
  const expanded: Board = Array.from({ length: 10 }, (_, r) =>
    Array.from({ length: 10 }, (_, c) => r > 0 && r < 9 && c > 0 && c < 9 ? board[r - 1][c - 1] : null));
  expect(applyResolvedMove(expanded, [4, 5], [3, 6])?.capture?.square).toEqual([4, 6]);
});

test.each<Side>(['white', 'black'])('upgraded %s pawn can capture a disclosed hidden diagonal target without exposing its type', side => {
  const board = emptyBoard(), row = side === 'white' ? 5 : 2;
  const direction = side === 'white' ? -1 : 1;
  const opponent = side === 'white' ? 'black' : 'white';
  board[row][2] = { side, type: 'pawn', upgraded: true };
  board[row + 2 * direction][4] = { side: opponent, type: 'queen', concealed: 1 };
  expect(moveOptions(board, row, 2)).toContainEqual([row + 2 * direction, 4]);
  expect(resolveMove(board, [row, 2], [row + 2 * direction, 4])).toEqual([row + 2 * direction, 4]);
  board[row + direction][3] = { side: opponent, type: 'pawn' };
  expect(moveOptions(board, row, 2)).not.toContainEqual([row + 2 * direction, 4]);
});

test('upgraded pawn hidden captures still respect king safety', () => {
  const board = emptyBoard();
  board[7][4] = { side: 'white', type: 'king' };
  board[5][4] = { side: 'white', type: 'pawn', upgraded: true };
  board[0][4] = { side: 'black', type: 'rook' };
  board[3][6] = { side: 'black', type: 'queen', concealed: 1 };
  expect(moveOptions(board, 5, 4)).not.toContainEqual([3, 6]);
  expect(resolveMove(board, [5, 4], [3, 6])).toBeNull();
});
