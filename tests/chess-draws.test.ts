import { beforeAll, describe, expect, it } from 'vitest';
import type { Side, Square } from '../src/game';
import { Match } from '../src/online-match';
import { positionKey, startHistory } from '../src/rules';

function playing() {
  const game = new Match();
  game.act('white', { type: 'setup', interval: 8, fogOfWar: false });
  game.act('white', { type: 'ban', id: game.draft[0] });
  game.act('black', { type: 'ban', id: game.draft[1] });
  return game;
}

function captureLastRook(material: ('bishop' | 'knight')[], allowDecoy = false) {
  const game = playing();
  game.banned = [allowDecoy ? 'expand' : 'decoy', material.includes('bishop') ? 'detour' : 'leap'];
  game.board = game.board.map(rank => rank.map(() => null));
  game.board[0][7] = { side: 'black', type: 'king' };
  game.board[7][1] = { side: 'white', type: 'king' };
  game.board[7][2] = { side: 'black', type: 'rook' };
  material.forEach((type, file) => { game.board[6][file] = { side: 'white', type }; });
  game.act('white', { type: 'move', from: [7, 1], to: [7, 2] });
  return game;
}

// Exercise the match API with the variant's automatic draw thresholds.
describe.each([
  { name: 'bare kings', material: [] },
  { name: 'king and bishop vs king', material: ['bishop'] },
  { name: 'king and knight vs king', material: ['knight'] },
] as const)('dead position: $name', ({ material }) => {
  let game: Match;
  beforeAll(() => {
    game = captureLastRook([...material]);
    expect(game.board[7][2]?.type).toBe('king');
    expect(game.view('black').checked).toBe(false);
  });

  it('draws immediately when checkmate becomes impossible', () => {
    expect(game.result).toEqual({ winner: null, reason: 'dead-position' });
  });
});

it('keeps a lone minor live when a future Decoy can obstruct an escape', () => {
  expect(captureLastRook(['bishop'], true).result).toBeNull();
});

it('distinguishes same-color bishops from a reachable change of color or a reserve pawn', () => {
  const game = playing();
  game.banned = ['decoy', 'detour'];
  game.board = game.board.map(rank => rank.map(() => null));
  game.board[7][0] = { type: 'king', side: 'white' };
  game.board[7][2] = { type: 'bishop', side: 'white' };
  game.board[0][7] = { type: 'king', side: 'black' };
  game.board[0][5] = { type: 'bishop', side: 'black' };
  for (const change of ['reserve', 'detour', 'opposite color', 'bank shot', 'none']) {
    const trial = Match.fromSnapshot(game.toSnapshot());
    if (change === 'reserve') trial.captured.push({ side: 'black', square: [2, 2] });
    if (change === 'detour') trial.banned = ['decoy', 'expand'];
    if (change === 'bank shot') trial.board[7][2]!.ability = 'bishop-bank';
    if (change === 'opposite color') {
      trial.board[0][4] = trial.board[0][5];
      trial.board[0][5] = null;
    }
    trial.act('white', { type: 'move', from: [7, 0], to: [6, 0] });
    expect(trial.result !== null).toBe(change === 'none' || change === 'bank shot');
  }
});

it('allows play with two knights vs a king: mate is possible even if not forced', () => {
  const game = captureLastRook(['knight', 'knight']);
  expect(game.view('black')).toMatchObject({ phase: 'playing', result: null });
});

describe('resignation against a bare king', () => {
  let game: Match;
  beforeAll(() => {
    game = captureLastRook(['knight', 'knight']);
    game.act('white', { type: 'concede' });
  });

  it('draws when the opponent cannot possibly give mate', () => {
    expect(game.result).toEqual({ winner: null, reason: 'no-mating-potential' });
  });
});

it.each([4, 6, 8, 10])('unlocks agreement only after the third choice per player at interval %i', interval => {
  const game = playing();
  game.interval = interval;
  game.counts.white = interval * 3 - 1;
  game.rewarded.white = interval * 2;
  expect(game.view('white').canOfferDraw).toBe(false);
  expect(() => game.act('white', { type: 'offer-draw' })).toThrow();
  game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
  expect(game.view('black').canOfferDraw).toBe(false);
  game.act('black', { type: 'move', from: [1, 4], to: [3, 4] });
  expect(game.phase).toBe('choice');
  expect(() => game.act('white', { type: 'offer-draw' })).toThrow();
  const id = game.offered[0];
  game.act('white', { type: 'pick', id });
  expect(game.view('white').canOfferDraw).toBe(true);
  game.act('white', { type: 'offer-draw' });
  const restored = Match.fromSnapshot(game.toSnapshot());
  restored.act('black', { type: 'respond-draw', accept: true });
  expect(restored.result).toEqual({ winner: null, reason: 'agreement' });
});

it('rejects a premature agreement without creating an offer', () => {
  const game = playing();
  expect(() => game.act('white', { type: 'offer-draw' })).toThrow();
  expect(() => game.act('black', { type: 'respond-draw', accept: true })).toThrow();
  expect(game.result).toBeNull();
});

it('automatically draws on the third occurrence, including the starting position and after reconnect', () => {
  const game = playing();
  const cycle: [Square, Square][] = [[[7,6],[5,5]], [[0,6],[2,5]], [[5,5],[7,6]], [[2,5],[0,6]]];
  for (let ply = 0; ply < 7; ply++) {
    const [from, to] = cycle[ply % 4];
    game.act(game.turn, { type: 'move', from, to });
  }
  expect(game.result).toBeNull();
  const restored = Match.fromSnapshot(game.toSnapshot());
  const [from, to] = cycle[3];
  expect(restored.act('black', { type: 'move', from, to })).toEqual([
    expect.objectContaining({ type: 'move', from, to }),
    { type: 'finished', winner: null, reason: 'threefold' },
  ]);
  expect(restored.result?.reason).toBe('threefold');
});

it('compares effective castling rights and only legal en passant captures', () => {
  const game = playing();
  const initial = positionKey(game);
  delete game.board[7][7]!.castleEligible;
  expect(positionKey(game)).not.toBe(initial);
  game.board = game.board.map(rank => rank.map(() => null));
  game.board[0][0] = { type: 'king', side: 'black' };
  game.board[0][4] = { type: 'rook', side: 'black' };
  game.board[7][4] = { type: 'king', side: 'white' };
  game.board[3][4] = { type: 'pawn', side: 'white' };
  game.board[3][3] = { type: 'pawn', side: 'black' };
  const pinned = positionKey(game);
  game.board[3][3].enPassantVulnerable = true;
  expect(positionKey(game)).toBe(pinned);
  game.board[0][4] = null;
  const available = positionKey(game);
  delete game.board[3][3].enPassantVulnerable;
  expect(positionKey(game)).not.toBe(available);
});

it('treats held cards as part of the repeated position, ignoring their order', () => {
  const game = playing();
  const initial = positionKey(game);
  game.hands.white = ['recon', 'fortify'];
  const holding = positionKey(game);
  expect(holding).not.toBe(initial);
  game.hands.white = ['fortify', 'recon'];
  expect(positionKey(game)).toBe(holding);
  game.hands = { white: [], black: ['recon', 'fortify'] };
  expect(positionKey(game)).not.toBe(holding);
  game.hands.black = [];
  expect(positionKey(game)).toBe(initial);
});

it('ignores private visibility and offer timing but compares live effects, reserves and expiry', () => {
  const game = playing();
  game.banned = ['expand', 'detour'];
  const initial = positionKey(game);
  game.board[6][0]!.concealed = 2;
  game.reveal.add('1,1');
  game.counts.white += 10;
  expect(positionKey(game)).toBe(initial);
  game.captured.push({ side: 'black', square: [4, 2] });
  expect(positionKey(game)).not.toBe(initial);
  game.captured = [];
  game.board[7][1]!.ability = 'knight-leap';
  expect(positionKey(game)).not.toBe(initial);
  game.board[4][4] = { type: 'pawn', side: 'white', decoy: true, decoyTurns: 2 };
  const withDecoy = positionKey(game);
  game.board[4][4].decoyTurns = 1;
  expect(positionKey(game)).not.toBe(withDecoy);
});

it.each([true, false])('counts a Decoy capture but not passive expiry as a clock reset (capture: %s)', capture => {
  const saved = playing().toSnapshot();
  saved.board[5][5] = { type: 'pawn', side: 'black', decoy: true, decoyTurns: 1 };
  saved.history!.halfmoves = 98;
  const game = Match.fromSnapshot(saved);
  game.act('white', { type: 'move', from: [7, 6], to: [5, capture ? 5 : 7] });
  expect(game.toSnapshot().history?.halfmoves).toBe(capture ? 0 : 99);
  expect(game.captured).toEqual([]);
});

it('resets the clock instead of drawing when the 100th half-move is a pawn move', () => {
  const saved = playing().toSnapshot();
  saved.history!.halfmoves = 99;
  const game = Match.fromSnapshot(saved);
  game.act('white', { type: 'move', from: [6, 0], to: [5, 0] });
  expect(game.result).toBeNull();
  expect(game.toSnapshot().history?.halfmoves).toBe(0);
});

it('persists a pending clock reset across a power and reconnect without recording an extra position', () => {
  const snapshot = playing().toSnapshot();
  snapshot.phase = 'choice';
  snapshot.banned = ['expand', 'decoy'];
  snapshot.offered = ['field-promotion', 'fortify'];
  snapshot.board[3][0] = { side: 'white', type: 'pawn' };
  snapshot.history = { ...startHistory(snapshot), halfmoves: 99 };
  const game = Match.fromSnapshot(snapshot);
  game.act('white', { type: 'pick', id: 'field-promotion' });
  game.act('white', { type: 'power', id: 'field-promotion', target: '3,0' });
  expect(game.toSnapshot().history?.positions).toEqual(snapshot.history.positions);
  const restored = Match.fromSnapshot(game.toSnapshot());
  restored.act('white', { type: 'move', from: [7, 6], to: [5, 5] });
  expect(restored.toSnapshot().history?.halfmoves).toBe(0);
  expect(restored.result).toBeNull();
});

it('waits for the regular move when upgrading an old game after Field Promotion', () => {
  const saved = playing().toSnapshot();
  saved.banned = ['decoy', 'leap'];
  saved.counts = { white: saved.interval, black: saved.interval };
  saved.rewarded = { ...saved.counts, black: 0 };
  saved.board = saved.board.map(rank => rank.map(() => null));
  saved.board[0][0] = { side: 'black', type: 'king' };
  saved.board[7][7] = { side: 'white', type: 'king' };
  saved.board[3][4] = { side: 'white', type: 'knight' };
  saved.usedPowers = ['field-promotion'];
  delete saved.history;
  const restored = Match.fromSnapshot(saved);
  expect(restored.view('white')).toMatchObject({ phase: 'playing', trackingFrom: 2 * saved.interval + 1 });
  restored.act('white', { type: 'move', from: [7, 7], to: [6, 7] });
  expect(restored.result?.reason).toBe('dead-position');
  expect(restored.toSnapshot().history?.halfmoves).toBe(0);
  expect(Object.values(restored.toSnapshot().history!.positions)).toEqual([1]);
});

it('gives mate priority on the 100th quiet half-move', () => {
  const game = playing();
  game.act('white', { type: 'move', from: [6, 5], to: [5, 5] });
  game.act('black', { type: 'move', from: [1, 4], to: [3, 4] });
  game.act('white', { type: 'move', from: [6, 6], to: [4, 6] });
  const saved = game.toSnapshot();
  saved.history!.halfmoves = 99;
  const trial = Match.fromSnapshot(saved);
  trial.act('black', { type: 'move', from: [0, 3], to: [4, 7] });
  expect(trial.result).toEqual({ winner: 'black', reason: 'checkmate' });
});

describe('50 moves by each player without a pawn move or capture', () => {
  let game: Match;
  beforeAll(() => {
    game = new Match();
    game.act('white', { type: 'setup', interval: 8 });
    // Only kings move. With these bans no available perk can change the board geometry or obstruct their paths.
    game.draft = ['expand', 'decoy', 'recon', 'scout', 'watch'];
    game.act('white', { type: 'ban', id: 'expand' });
    game.act('black', { type: 'ban', id: 'decoy' });
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][0] = { side: 'white', type: 'rook' };
    game.board[7][3] = { side: 'white', type: 'king' };
    game.board[0][3] = { side: 'black', type: 'king' };
    // Circuits of 10 and 8 moves repeat together only after 40 full moves.
    const paths: Record<Side, Square[]> = {
      white: [[7,3], [7,4], [7,5], [7,6], [7,7], [6,7], [6,6], [6,5], [6,4], [6,3]],
      black: [[0,3], [0,4], [0,5], [0,6], [1,6], [1,5], [1,4], [1,3]],
    };
    for (let ply = 0; ply < 100; ply++) {
      expect(game.result).toBeNull();
      const side = game.turn;
      if (game.phase === 'choice') {
        const id = game.offered[0];
        game.act(side, { type: 'pick', id });
        game.act(side, { type: 'power', id, target: game.view(side).targets[id][0]?.value });
      }
      const path = paths[side], index = game.counts[side] % path.length;
      const [move] = game.act(side, { type: 'move', from: path[index], to: path[(index + 1) % path.length] });
      expect(move).toMatchObject({ type: 'move', capture: null });
    }
    expect(game.counts).toEqual({ white: 50, black: 50 });
  });

  it('automatically draws without a claim', () => {
    expect(game.result).toEqual({ winner: null, reason: 'fifty-move' });
  });
});
