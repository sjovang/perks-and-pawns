import { describe, expect, it } from 'vitest';
import { Match, type MatchEvent } from '../src/online-match';

function started() {
  const game = new Match();
  game.act('white', { type: 'setup', interval: 6 });
  game.act('white', { type: 'ban', id: game.draft[0] });
  game.act('black', { type: 'ban', id: game.draft[1] });
  return game;
}

describe('multiplayer match', () => {
  it('enforces setup, bans and turns on the server', () => {
    const game = new Match();
    expect(() => game.act('black', { type: 'setup', interval: 6 })).toThrow();
    game.act('white', { type: 'setup', interval: 6 });
    expect(() => game.act('black', { type: 'ban', id: game.draft[0] })).toThrow();
    game.act('white', { type: 'ban', id: game.draft[0] });
    expect(() => game.act('black', { type: 'ban', id: game.draft[0] })).toThrow();
    game.act('black', { type: 'ban', id: game.draft[1] });
    expect(() => game.act('black', { type: 'move', from: [1, 0], to: [2, 0] })).toThrow();
    game.act('white', { type: 'move', from: [6, 0], to: [4, 0] });
    expect(game.turn).toBe('black');
    expect(game.view('black').board[1][0]?.side).toBe('black');
    expect(() => game.act('white', { type: 'move', from: [6, 1], to: [4, 1] })).toThrow();
  });

  it('does not send unseen pieces or private opponent power details', () => {
    const game = started();
    expect(game.view('white').board[0][0]).toBeNull();
    game.board[5][0] = { side: 'black', type: 'pawn', decoy: true };
    expect(game.view('white').board[5][0]).toEqual({ side: 'black', type: 'pawn' });
    game.board[5][0] = { side: 'black', type: 'pawn', concealed: 2 };
    expect(game.view('white').board[5][0]).toBeNull();
  });

  it('only exposes power choices and targets to the acting player', () => {
    const game = started();
    game.phase = 'choice';
    game.offered = ['scout', 'recon'];
    expect(game.view('white').targets.scout.length).toBeGreaterThan(0);
    expect(game.view('black').offered).toEqual([]);
    expect(game.view('black').targets).toEqual({});
    expect(() => game.act('black', { type: 'power', id: 'recon' })).toThrow();
    game.act('white', { type: 'power', id: 'recon' });
    expect(game.phase).toBe('playing');
    expect(game.view('white').board[0][0]?.type).toBe('rook');
    expect(game.view('black').board[7][0]).toBeNull();
  });

  it('round-trips a JSON snapshot, including the reveal set, without changing either view', () => {
    const game = started();
    game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    game.reveal.add('0,0');
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    expect(restored.toSnapshot()).toEqual(game.toSnapshot());
    expect(restored.view('white')).toEqual(game.view('white'));
    expect(restored.view('black')).toEqual(game.view('black'));
    expect(() => Match.fromSnapshot({ ...game.toSnapshot(), version: 99 as 1 })).toThrow(/version/);
  });

  it('records accepted actions as events and leaves state unchanged when an action is rejected', () => {
    const game = new Match();
    expect(game.act('white', { type: 'setup', interval: 6 })).toEqual([{ type: 'setup', side: 'white', interval: 6, draft: game.draft }]);
    expect(game.act('white', { type: 'ban', id: game.draft[0] })).toEqual([{ type: 'ban', side: 'white', power: game.draft[0] }]);
    game.act('black', { type: 'ban', id: game.draft[1] });
    const before = game.toSnapshot();
    expect(() => game.act('white', { type: 'move', from: [6, 4], to: [3, 4] })).toThrow();
    expect(game.toSnapshot()).toEqual(before);
    const events = game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    expect(events).toEqual([{ type: 'move', side: 'white', from: [6, 4], requested: [4, 4], to: [4, 4], capture: null, promoted: false }]);
  });

  it('records the result when a game ends', () => {
    const game = started();
    const events: MatchEvent[] = [];
    events.push(...game.act('white', { type: 'move', from: [6, 5], to: [5, 5] }));
    events.push(...game.act('black', { type: 'move', from: [1, 4], to: [3, 4] }));
    events.push(...game.act('white', { type: 'move', from: [6, 6], to: [4, 6] }));
    events.push(...game.act('black', { type: 'move', from: [0, 3], to: [4, 7] }));
    expect(game.phase).toBe('over');
    expect(game.result).toEqual({ winner: 'black', reason: 'checkmate' });
    expect(events.at(-1)).toEqual({ type: 'finished', winner: 'black', reason: 'checkmate' });
    expect(Match.fromSnapshot(game.toSnapshot()).result).toEqual(game.result);
  });
});
