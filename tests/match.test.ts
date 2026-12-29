import { beforeAll, describe, expect, test } from 'vitest';
import { applyMatchAction, createMatch, type Match } from '../src/match';
import type { Board } from '../src/game';
import { powers, targets } from '../src/powerups';

const now = '2026-01-01T00:00:00.000Z';
const random = () => 0;

test('accepts the available power-up intervals for new matches', () => {
  for (const interval of [4, 6, 8]) expect(createMatch(interval, now, random).interval).toBe(interval);
  expect(() => createMatch(10, now, random)).toThrow('Invalid power-up interval');
});

function playing(): Match {
  let match = createMatch(6, now, random);
  match = applyMatchAction(match, 'white', { type: 'ban', power: match.draft[0] }, now, random);
  return applyMatchAction(match, 'black', { type: 'ban', power: match.draft[1] }, now, random);
}

test('draft and bans enforce player order and preserve the original state', () => {
  const initial = createMatch(6, now, random);
  expect(new Set(initial.draft).size).toBe(5);
  expect(() => applyMatchAction(initial, 'black', { type: 'ban', power: initial.draft[0] }, now)).toThrow('Not your turn');
  const next = applyMatchAction(initial, 'white', { type: 'ban', power: initial.draft[0] }, now);
  expect(initial.banned).toEqual([]);
  expect(() => applyMatchAction(next, 'black', { type: 'ban', power: initial.draft[0] }, now)).toThrow('Invalid ban');
  expect(playing().turn).toBe('white');
});

test('moves capture the request, resolved move and position and enforce turn order', () => {
  const match = playing();
  const next = applyMatchAction(match, 'white', { type: 'move', from: [6, 4], to: [4, 4] }, now);
  expect(match.board[6][4]?.type).toBe('pawn');
  expect(next.board[4][4]?.type).toBe('pawn');
  expect(next.events.at(-1)).toMatchObject({
    type: 'move', side: 'white', from: [6, 4], requested: [4, 4], to: [4, 4],
    position: { turn: 'black', moveCounts: { white: 1, black: 0 } },
  });
  expect(() => applyMatchAction(next, 'white', { type: 'move', from: [4, 4], to: [3, 4] }, now)).toThrow('Not your turn');
  expect(() => applyMatchAction(next, 'black', { type: 'move', from: [6, 0], to: [5, 0] }, now)).toThrow('Invalid piece');
  expect(JSON.parse(JSON.stringify(next))).toEqual(next);
});

test('records offered and selected powers and prevents unoffered choices', () => {
  const match = playing();
  match.moveCounts.black = 6;
  const offered = applyMatchAction(match, 'white', { type: 'move', from: [6, 4], to: [4, 4] }, now, random);
  expect(offered.phase).toBe('power');
  expect(offered.events.at(-1)).toMatchObject({ type: 'offer', side: 'black', powers: offered.offered });
  expect(() => applyMatchAction(offered, 'black', { type: 'power', power: offered.banned[0] }, now)).toThrow('Invalid power choice');
  const power = offered.offered[0];
  const target = targets(power, { board: offered.board, captured: offered.captured, reveal: new Set(offered.reveal), message: '' }, 'black')[0]?.value;
  const next = applyMatchAction(offered, 'black', { type: 'power', power, target }, now);
  expect(next.events.at(-1)).toMatchObject({ type: 'power', side: 'black', power });
  expect(next.phase).toBe('playing');
  expect(JSON.parse(JSON.stringify(next))).toEqual(next);
});

test('refills the non-banned pool when no unused card is playable', () => {
  const match = playing();
  match.moveCounts.black = 6;
  match.banned = ['recon', 'expand'];
  match.usedPowers = powers.map(({ id }) => id).filter(id => id !== 'sub' && !match.banned.includes(id));
  const next = applyMatchAction(match, 'white', { type: 'move', from: [6, 4], to: [4, 4] }, now, () => 0.999);
  expect(next).toMatchObject({ phase: 'power', offered: ['upgrade', 'scout'], usedPowers: [] });
});

test('resignation ends a game once and assigns the opponent as winner', () => {
  const match = applyMatchAction(playing(), 'black', { type: 'resign' }, now);
  expect(match.result).toEqual({ winner: 'white', reason: 'resignation' });
  expect(match.events.at(-1)).toMatchObject({ type: 'finished', winner: 'white', reason: 'resignation' });
  expect(() => applyMatchAction(match, 'white', { type: 'resign' }, now)).toThrow('Game has finished');
});

function endgame() {
  const match = playing();
  const board: Board = Array.from({ length: 8 }, () => Array(8).fill(null));
  board[0][0] = { side: 'black', type: 'king' };
  board[2][2] = { side: 'white', type: 'king' };
  board[2][1] = { side: 'white', type: 'queen' };
  match.board = board;
  return match;
}

test('records checkmate after a legal move', () => {
  const next = applyMatchAction(endgame(), 'white', { type: 'move', from: [2, 1], to: [1, 1] }, now);
  expect(next.result).toEqual({ winner: 'white', reason: 'checkmate' });
  expect(next.events.at(-1)).toMatchObject({ type: 'finished', winner: 'white', reason: 'checkmate' });
});

test('records the move that automatically draws and resets the clock for a promotion', () => {
  const match = playing();
  match.board[1][2] = { side: 'white', type: 'pawn' };
  match.board[0][2] = null;
  match.history.halfmoves = 99;
  const drawn = applyMatchAction(match, 'white', { type: 'move', from: [7, 6], to: [5, 5] }, now);
  expect(drawn.result).toEqual({ winner: null, reason: 'fifty-move' });
  expect(drawn.events.slice(-2)).toMatchObject([{ type: 'move', to: [5, 5] }, { type: 'finished', reason: 'fifty-move' }]);
  const promoted = applyMatchAction(match, 'white', { type: 'move', from: [1, 2], to: [0, 2], promotion: 'knight' }, now);
  expect(promoted.board[0][2]).toEqual({ side: 'white', type: 'knight' });
  expect(promoted.history.halfmoves).toBe(0);
  expect(promoted.result).toBeNull();
  expect(match.board[1][2]?.type).toBe('pawn');
});

describe.each([
  { file: 1, reason: 'checkmate', winner: 'white' },
  { file: 2, reason: 'stalemate', winner: null },
])('$reason when a perk is due', ({ file, reason, winner }) => {
  let next: Match;
  beforeAll(() => {
    const match = endgame();
    match.moveCounts = { white: 6, black: 6 };
    match.rewarded.white = 6;
    next = applyMatchAction(match, 'white', { type: 'move', from: [2, 1], to: [1, file] }, now, random);
    expect(next.board[1][file]?.type).toBe('queen');
  });

  test('ends the game before offering a power, like the online match', () => {
    expect(next.result).toEqual({ winner, reason });
  });
});
