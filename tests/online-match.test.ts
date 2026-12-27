import { describe, expect, it } from 'vitest';
import { isChess960BackRank, type PieceType } from '../src/game';
import { Match, type MatchEvent } from '../src/online-match';
import { powers } from '../src/powerups';

function started(interval = 6, fogOfWar?: boolean) {
  const game = new Match();
  game.act('white', { type: 'setup', interval, fogOfWar });
  game.act('white', { type: 'ban', id: game.draft[0] });
  game.act('black', { type: 'ban', id: game.draft[1] });
  return game;
}

describe('multiplayer match', () => {
  it.each(['white', 'black'] as const)('enforces setup, bans and turns with a %s host', host => {
    const game = new Match();
    const guest = host === 'white' ? 'black' : 'white';
    expect(() => game.act(guest, { type: 'setup', interval: 6 }, host)).toThrow();
    game.act(host, { type: 'setup', interval: 6 }, host);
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

  it('shows the whole board without fog markers, but still enforces legal moves and reports check', () => {
    const game = started(6, false);
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][0] = { side: 'white', type: 'king' };
    game.board[4][4] = { side: 'white', type: 'rook' };
    game.board[2][0] = { side: 'black', type: 'king' };
    game.board[2][4] = { side: 'black', type: 'rook', concealed: 2 };

    const snapshot = game.toSnapshot();
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(snapshot)));
    for (const side of ['white', 'black'] as const) {
      const view = restored.view(side);
      expect(view).toMatchObject({ fogOfWar: false, threatened: [], attacking: [], attackTargets: [] });
      expect(view.visible).toHaveLength(64);
      expect(view.board[2][4]).toMatchObject({ side: 'black', type: 'rook' });
      expect(view.board[4][4]).toMatchObject({ side: 'white', type: 'rook' });
    }

    delete snapshot.fogOfWar;
    const legacy = Match.fromSnapshot(snapshot).view('white');
    expect(legacy).toMatchObject({ fogOfWar: true, threatened: ['4,4'], attacking: ['4,4'], attackTargets: ['2,4'] });
    expect(legacy.board[2][4]).toBeNull();

    expect(restored.view('white').options['4,4']).toContainEqual([2, 4]);
    expect(restored.view('white').options['4,4']).not.toContainEqual([0, 4]);
    expect(() => restored.act('white', { type: 'move', from: [4, 4], to: [0, 4] })).toThrow();
    expect(restored.act('white', { type: 'move', from: [4, 4], to: [2, 4] })[0]).toMatchObject({
      opponentVisibility: { from: true, to: true },
    });
    expect(restored.view('black')).toMatchObject({ checked: true, lastMove: [[4, 4], [2, 4]] });
  });

  it('remembers your own decoy without lifting fog around it', () => {
    const game = started();
    const decoy = { side: 'white', type: 'pawn', decoy: true, decoyTurns: 1 } as const;
    game.board[2][3] = decoy;
    game.board[5][3] = { side: 'white', type: 'rook' };
    const whiteView = game.view('white');
    expect(whiteView.visible).not.toContain('2,3');
    expect(whiteView.visible).not.toContain('1,3');
    expect(whiteView.board[2][3]).toEqual(decoy);
    expect(whiteView.board[1][3]).toBeNull();
    expect(whiteView.options['5,3']).toContainEqual([3, 3]);
    expect(whiteView.options['5,3']).not.toContainEqual([2, 3]);
    expect(game.view('black').board[2][3]).toEqual({ side: 'white', type: 'pawn' });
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

  it('lets a bishop capture one square straight with Detour, then consumes the ability', () => {
    const game = started();
    game.board[4][4] = { side: 'white', type: 'bishop' };
    game.board[4][5] = { side: 'black', type: 'pawn' };
    expect(game.view('white').options['4,4']).not.toContainEqual([4, 5]);
    game.phase = 'choice';
    game.offered = ['detour'];
    game.act('white', { type: 'power', id: 'detour', target: '4,4' });
    expect(game.view('white').options['4,4']).toContainEqual([4, 5]);
    expect(game.view('white').options['4,4']).not.toContainEqual([2, 4]);
    const [event] = game.act('white', { type: 'move', from: [4, 4], to: [4, 5] });
    expect(event).toMatchObject({ capture: { type: 'pawn', square: [4, 5] } });
    expect(game.board[4][5]).toEqual({ side: 'white', type: 'bishop' });
  });

  it('counts each seat’s own moves and keeps its perk due through the offer and a reload', () => {
    const game = started(8);
    expect(game.view('white').movesUntilPerk).toBe(8);
    game.counts = { white: 7, black: 6 };
    expect(game.view('white').movesUntilPerk).toBe(1);
    expect(game.view('black').movesUntilPerk).toBe(2);

    game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    const beforeOffer = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    expect(beforeOffer.view('white')).toMatchObject({ phase: 'playing', movesUntilPerk: 0, offered: [] });
    expect(beforeOffer.view('black').movesUntilPerk).toBe(2);

    beforeOffer.act('black', { type: 'move', from: [1, 4], to: [3, 4] });
    const afterOffer = Match.fromSnapshot(JSON.parse(JSON.stringify(beforeOffer.toSnapshot())));
    const white = afterOffer.view('white');
    expect(white).toMatchObject({ phase: 'choice', movesUntilPerk: 0 });
    expect(afterOffer.view('black')).toMatchObject({ movesUntilPerk: 1, offered: [], targets: {} });
    expect(afterOffer.view('black')).not.toHaveProperty('counts');
    expect(afterOffer.view('black')).not.toHaveProperty('rewarded');

    const id = white.offered[0];
    afterOffer.act('white', { type: 'power', id, target: white.targets[id][0]?.value });
    const afterChoice = Match.fromSnapshot(afterOffer.toSnapshot());
    expect(afterChoice.view('white')).toMatchObject({ phase: 'playing', movesUntilPerk: 8, offered: [] });
    expect(afterChoice.view('black').movesUntilPerk).toBe(1);
  });

  it('does not display perk timing before the bans are complete', () => {
    const game = new Match();
    expect(game.view('white').movesUntilPerk).toBeNull();
    game.act('white', { type: 'setup', interval: 10 });
    expect(game.view('black').movesUntilPerk).toBeNull();
  });

  it('shares used cards across seats and saves unchosen cards for a later offer', () => {
    const game = Match.fromSnapshot({
      ...started().toSnapshot(),
      phase: 'choice',
      offered: ['recon', 'expand'],
      banned: ['radar', 'scout'],
      usedPowers: powers.map(({ id }) => id).filter(id => !['recon', 'expand', 'radar', 'scout'].includes(id)),
      counts: { white: 6, black: 6 },
      rewarded: { white: 6, black: 0 },
    });
    game.act('white', { type: 'power', id: 'recon' });
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    const events = restored.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    expect(events.at(-1)).toEqual({ type: 'offer', side: 'black', powers: ['expand'] });
    expect(() => restored.act('black', { type: 'power', id: 'recon' })).toThrow('That action is not available.');
    restored.act('black', { type: 'power', id: 'expand' });
    expect(restored.board).toHaveLength(10);
  });

  it('refills immediately when the only unused card is unplayable, without restoring bans', () => {
    const game = Match.fromSnapshot({
      ...started().toSnapshot(),
      banned: ['recon', 'expand'],
      usedPowers: powers.map(({ id }) => id).filter(id => !['sub', 'recon', 'expand'].includes(id)),
      counts: { white: 0, black: 6 },
    });
    const events = game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    const view = game.view('black');
    expect(view).toMatchObject({ phase: 'choice', movesUntilPerk: 0 });
    expect(events.at(-1)).toEqual({ type: 'offer', side: 'black', powers: view.offered });
    expect(view.offered).toHaveLength(2);
    expect(view.offered.some(id => ['sub', 'recon', 'expand'].includes(id))).toBe(false);
    const id = view.offered[0];
    game.act('black', { type: 'power', id, target: view.targets[id][0]?.value });
    expect(game.toSnapshot().usedPowers).toEqual([id]);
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
    expect(game.act('white', { type: 'setup', interval: 6 })).toEqual([{ type: 'setup', side: 'white', interval: 6, fogOfWar: true, variant: 'standard', draft: game.draft }]);
    expect(game.act('white', { type: 'ban', id: game.draft[0] })).toEqual([{ type: 'ban', side: 'white', power: game.draft[0] }]);
    game.act('black', { type: 'ban', id: game.draft[1] });
    const before = game.toSnapshot();
    expect(() => game.act('white', { type: 'move', from: [6, 4], to: [3, 4] })).toThrow();
    expect(game.toSnapshot()).toEqual(before);
    const events = game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    expect(events).toEqual([{
      type: 'move', side: 'white', from: [6, 4], requested: [4, 4], to: [4, 4], capture: null, promoted: false,
      opponentVisibility: { from: false, to: false },
    }]);
  });

  it('sets up a mirrored Fischer Random position that survives snapshots and rejects unknown variants', () => {
    const rejected = new Match();
    expect(() => rejected.act('white', { type: 'setup', interval: 6, variant: 'crazyhouse' as never })).toThrow();
    expect(rejected.phase).toBe('setup');
    const game = new Match();
    const [event] = game.act('white', { type: 'setup', interval: 6, variant: 'chess960' });
    expect(event).toMatchObject({ type: 'setup', variant: 'chess960' });
    const white = game.board[7].map(piece => piece?.type);
    expect(game.board[0].map(piece => piece?.type)).toEqual(white);
    expect(isChess960BackRank(white as PieceType[])).toBe(true);
    const restored = Match.fromSnapshot(game.toSnapshot());
    expect(restored.view('white')).toMatchObject({ variant: 'chess960', board: game.view('white').board });
    const { variant: _, ...legacy } = new Match().toSnapshot();
    expect(Match.fromSnapshot(legacy).variant).toBe('standard');
  });

  it('records a Chess960 castle made by moving the king onto its rook', () => {
    const game = started();
    game.board[7] = [null, { side: 'white', type: 'rook', castleEligible: true }, { side: 'white', type: 'king', castleEligible: true },
      null, null, null, null, { side: 'white', type: 'rook', castleEligible: true }];
    const [event] = game.act('white', { type: 'move', from: [7, 2], to: [7, 1] });
    expect(event).toMatchObject({ type: 'move', requested: [7, 1], to: [7, 2], castled: true });
    expect(game.board[7][2]).toEqual({ side: 'white', type: 'king' });
    expect(game.board[7][3]).toEqual({ side: 'white', type: 'rook' });
    expect(game.board[7][1]).toBeNull();
    expect(game.notice).toBe('');
  });

  it('does not record the origin of a concealed piece even when its square is visible', () => {
    const game = started();
    game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    game.act('black', { type: 'move', from: [1, 3], to: [3, 3] });
    expect(game.view('black').board[4][4]).not.toBeNull();
    game.board[4][4]!.concealed = 1;
    expect(game.view('black').board[4][4]).toBeNull();
    const [move] = game.act('white', { type: 'move', from: [4, 4], to: [3, 4] });
    expect(move).toMatchObject({ opponentVisibility: { from: false, to: true } });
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
    for (const side of ['white', 'black'] as const) {
      expect(game.view(side)).toMatchObject({ result: game.result, movesUntilPerk: null });
    }
  });
});
