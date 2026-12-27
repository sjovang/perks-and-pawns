import { beforeAll, describe, expect, it } from 'vitest';
import type { Side, Square } from '../src/game';
import { Match } from '../src/online-match';

function playing() {
  const game = new Match();
  game.act('white', { type: 'setup', interval: 10, fogOfWar: false });
  game.act('white', { type: 'ban', id: game.draft[0] });
  game.act('black', { type: 'ban', id: game.draft[1] });
  return game;
}

function captureLastRook(material: ('bishop' | 'knight')[]) {
  const game = playing();
  game.board = game.board.map(rank => rank.map(() => null));
  game.board[0][7] = { side: 'black', type: 'king' };
  game.board[7][1] = { side: 'white', type: 'king' };
  game.board[7][2] = { side: 'black', type: 'rook' };
  material.forEach((type, file) => { game.board[6][file] = { side: 'white', type }; });
  game.act('white', { type: 'move', from: [7, 1], to: [7, 2] });
  return game;
}

// FIDE Laws of Chess, Articles 5 and 9. Exercise the actual match API, not hypothetical draw claims.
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

  it.fails('draws immediately when checkmate becomes impossible', () => {
    expect(game.result).toMatchObject({ winner: null });
  });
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

  it.fails('draws when the opponent cannot possibly give mate', () => {
    expect(game.result).toMatchObject({ winner: null });
  });
});

it('allows draw agreement after both players have moved, including after reload', () => {
  const game = playing();
  game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
  game.act('black', { type: 'move', from: [1, 4], to: [3, 4] });
  game.act('white', { type: 'offer-draw' });
  const restored = Match.fromSnapshot(game.toSnapshot());
  restored.act('black', { type: 'respond-draw', accept: true });
  expect(restored.result).toEqual({ winner: null, reason: 'agreement' });
});

describe('premature draw agreement', () => {
  let game: Match;
  beforeAll(() => {
    game = playing();
    game.act('white', { type: 'offer-draw' });
    game.act('black', { type: 'respond-draw', accept: true });
  });

  it.fails('cannot end the game before both players have moved', () => {
    expect(game.result).toBeNull();
  });
});

describe('fivefold repetition', () => {
  let game: Match;
  beforeAll(() => {
    game = playing();
    for (let cycle = 0; cycle < 4; cycle++) {
      expect(game.result).toBeNull();
      game.act('white', { type: 'move', from: [7, 6], to: [5, 5] });
      game.act('black', { type: 'move', from: [0, 6], to: [2, 5] });
      game.act('white', { type: 'move', from: [5, 5], to: [7, 6] });
      game.act('black', { type: 'move', from: [2, 5], to: [0, 6] });
    }
    expect(game.counts).toEqual({ white: 8, black: 8 });
  });

  it.fails('automatically draws on the fifth occurrence including the starting position', () => {
    expect(game.result).toMatchObject({ winner: null });
  });
});

describe('75 moves by each player without a pawn move or capture', () => {
  let game: Match;
  beforeAll(() => {
    game = new Match();
    game.act('white', { type: 'setup', interval: 10 });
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
    for (let ply = 0; ply < 150; ply++) {
      const side = game.turn;
      if (game.phase === 'choice') {
        const id = game.offered[0];
        game.act(side, { type: 'power', id, target: game.view(side).targets[id][0]?.value });
      }
      const path = paths[side], index = game.counts[side] % path.length;
      const [move] = game.act(side, { type: 'move', from: path[index], to: path[(index + 1) % path.length] });
      expect(move).toMatchObject({ type: 'move', capture: null });
    }
    expect(game.counts).toEqual({ white: 75, black: 75 });
  });

  it.fails('automatically draws without a claim', () => {
    expect(game.result).toMatchObject({ winner: null });
  });
});
