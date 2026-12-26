import { describe, expect, it } from 'vitest';
import { Match } from '../src/online-match';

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
});
