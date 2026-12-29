import { beforeAll, describe, expect, it } from 'vitest';
import { inCheck, isChess960BackRank, promotions, type PieceType, type Side, type Square } from '../src/game';
import { Match, type MatchEvent } from '../src/online-match';
import { powers, type PowerId } from '../src/powerups';

function pickAndPlay(game: Match, side: Side, id: PowerId, target?: string) {
  game.act(side, { type: 'pick', id });
  return game.act(side, { type: 'power', id, target });
}

function started(interval = 6, fogOfWar?: boolean) {
  const game = new Match();
  game.act('white', { type: 'setup', interval, fogOfWar });
  game.act('white', { type: 'ban', id: game.draft[0] });
  game.act('black', { type: 'ban', id: game.draft[1] });
  return game;
}

function endgame() {
  const game = started(6, false);
  game.board = game.board.map(rank => rank.map(() => null));
  game.board[0][0] = { side: 'black', type: 'king' };
  game.board[2][2] = { side: 'white', type: 'king' };
  game.board[2][1] = { side: 'white', type: 'queen' };
  return game;
}

describe('multiplayer match', () => {
  it('accepts 4, 6, and 8 for new games while preserving existing 10-move games', () => {
    for (const interval of [4, 6, 8]) {
      const game = new Match();
      game.act('white', { type: 'setup', interval });
      expect(game.view('white').interval).toBe(interval);
    }
    const game = new Match();
    expect(game.view('white').interval).toBe(6);
    expect(() => game.act('white', { type: 'setup', interval: 10 })).toThrow();
    const legacy = Match.fromSnapshot({ ...started().toSnapshot(), interval: 10 });
    expect(legacy.view('white')).toMatchObject({ interval: 10, movesUntilPerk: 10 });
  });

  it.each([true, false])('shares and restores initiative setting %s for both seats', initiativeEnabled => {
    const game = new Match();
    const [event] = game.act('white', { type: 'setup', interval: 6, fogOfWar: false, initiativeEnabled });
    expect(event).toMatchObject({ type: 'setup', initiativeEnabled });
    const snapshot = JSON.parse(JSON.stringify(game.toSnapshot()));
    const restored = Match.fromSnapshot(snapshot);
    expect(restored.view('white').initiativeEnabled).toBe(initiativeEnabled);
    expect(restored.view('black').initiativeEnabled).toBe(initiativeEnabled);
    delete snapshot.initiativeEnabled;
    expect(Match.fromSnapshot(snapshot).view('white').initiativeEnabled).toBe(true);
  });

  it.each([true, false])('shares the full-board initiative with fog %s, only when enabled during play', fogOfWar => {
    const game = started(6, fogOfWar);
    game.board[1][0] = null;
    for (const side of ['white', 'black'] as const) {
      expect(game.view(side).initiative).toBe(-1);
    }
    if (fogOfWar) expect(game.view('white').board[0][0]).toBeNull();
    const restored = Match.fromSnapshot(game.toSnapshot());
    expect(restored.view('white').initiative).toBe(-1);
    restored.initiativeEnabled = false;
    expect(restored.view('white').initiative).toBeNull();
    expect(restored.view('black').initiative).toBeNull();
    restored.initiativeEnabled = true;
    restored.phase = 'over';
    expect(restored.view('white').initiative).toBeNull();
  });

  it.each([
    ['standard', false], ['standard', true], ['chess960', false], ['chess960', true],
  ] as const)('keeps legal replies and history across a %s reload with fog %s', (variant, fogOfWar) => {
    const game = new Match();
    game.act('white', { type: 'setup', interval: 6, variant, fogOfWar });
    game.act('white', { type: 'ban', id: game.draft[0] });
    game.act('black', { type: 'ban', id: game.draft[1] });
    game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    expect(restored.view('black').options['1,4']).toContainEqual([3, 4]);
    restored.act('black', { type: 'move', from: [1, 4], to: [3, 4] });
    expect(Object.keys(restored.toSnapshot().history!.positions)).toHaveLength(3);
    expect(restored.view('white').board[0][4] === null).toBe(fogOfWar);
  });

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

  it.each([
    { fog: true, lookout: false, glimpse: '3,4' },
    { fog: true, lookout: true, glimpse: null },
    { fog: false, lookout: false, glimpse: null },
  ])('renders a capture glimpse only on a fogged landing ($fog, $lookout)', ({ fog, lookout, glimpse }) => {
    const game = started(6, fog);
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][0] = { side: 'white', type: 'king' };
    game.board[7][4] = { side: 'white', type: 'rook' };
    game.board[3][4] = { side: 'black', type: 'knight' };
    game.board[0][7] = { side: 'black', type: 'king' };
    if (lookout) game.board[2][3] = { side: 'black', type: 'pawn' };

    game.act('white', { type: 'move', from: [7, 4], to: [3, 4] });
    expect(game.view('white').captureGlimpse).toBeNull();
    const saved = game.toSnapshot();
    const restored = Match.fromSnapshot(saved);
    const black = restored.view('black');
    expect(black.captureGlimpse).toBe(glimpse);
    expect(black.visible.includes('3,4')).toBe(!glimpse);
    expect(black.board[3][4]).toEqual({ side: 'white', type: 'rook' });
    if (glimpse) {
      const expanded = Match.fromSnapshot({ ...saved, phase: 'choice', banned: ['watch', 'scout'], offered: ['expand'] });
      pickAndPlay(expanded, 'black', 'expand');
      expect(expanded.view('black').captureGlimpse).toBe('4,5');
      expect(expanded.view('black').board[4][5]).toEqual({ side: 'white', type: 'rook' });
      expanded.act('black', { type: 'move', from: [1, 8], to: [1, 7] });
      expect(expanded.view('black').captureGlimpse).toBeNull();
      expect(expanded.view('black').board[4][5]).toBeNull();
    }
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

  it('keeps a picked card secret in its owner’s hand until they play it on a later turn', () => {
    const game = started();
    game.banned = ['radar', 'watch'];
    game.phase = 'choice';
    game.offered = ['scout', 'recon'];
    expect(game.view('white').targets).toEqual({});
    expect(game.view('black').offered).toEqual([]);
    expect(() => game.act('black', { type: 'pick', id: 'recon' })).toThrow();
    expect(() => game.act('white', { type: 'power', id: 'recon' })).toThrow();
    expect(() => game.act('white', { type: 'pick', id: 'radar' })).toThrow();
    expect(game.act('white', { type: 'pick', id: 'recon' })).toEqual([
      { type: 'pick', side: 'white', power: 'recon', offered: ['scout', 'recon'] },
    ]);
    expect(game.view('white')).toMatchObject({ phase: 'playing', offered: [], hand: ['recon'], opponentHandSize: 0, targets: { recon: [] } });
    expect(game.view('black')).toMatchObject({ hand: [], opponentHandSize: 1, targets: {} });
    expect(game.view('white').board[0][0]).toBeNull();

    game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    expect(() => game.act('white', { type: 'power', id: 'recon' })).toThrow();
    expect(() => game.act('black', { type: 'power', id: 'recon' })).toThrow();
    game.act('black', { type: 'move', from: [1, 4], to: [3, 4] });
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    expect(restored.view('white').hand).toEqual(['recon']);
    expect(restored.act('white', { type: 'power', id: 'recon' })).toMatchObject([{ type: 'power', side: 'white', power: 'recon' }]);
    expect(restored.view('white')).toMatchObject({ hand: [], targets: {} });
    expect(restored.view('black').opponentHandSize).toBe(0);
    expect(restored.view('white').board[0][0]?.type).toBe('rook');
    expect(() => restored.act('white', { type: 'power', id: 'recon' })).toThrow();
  });

  it('plays any number of held cards before the move and keeps each private result for that turn', () => {
    const game = started();
    game.hands.white = ['fortify', 'recon', 'fortify'];
    expect(Object.keys(game.view('white').targets).sort()).toEqual(['fortify', 'recon']);
    expect(() => game.act('white', { type: 'power', id: 'fortify', target: '0,0' })).toThrow();
    game.act('white', { type: 'power', id: 'fortify', target: '6,4' });
    game.act('white', { type: 'power', id: 'recon' });
    expect(game.hands.white).toEqual(['fortify']);
    expect(game.view('white').notice).toBe('Fortify activated. Reconnaissance activated.');
    expect(game.view('black').notice).toBe('');
    game.act('white', { type: 'move', from: [6, 3], to: [4, 3] });
    expect(game.view('white')).toMatchObject({ hand: ['fortify'], targets: {} });
  });

  it('lets a bishop capture one square straight with Detour, then consumes the ability', () => {
    const game = started();
    game.banned = ['radar', 'watch'];
    game.board[4][4] = { side: 'white', type: 'bishop' };
    game.board[4][5] = { side: 'black', type: 'pawn' };
    expect(game.view('white').options['4,4']).not.toContainEqual([4, 5]);
    game.phase = 'choice';
    game.offered = ['detour'];
    pickAndPlay(game, 'white', 'detour', '4,4');
    expect(game.view('white').options['4,4']).toContainEqual([4, 5]);
    expect(game.view('white').options['4,4']).not.toContainEqual([2, 4]);
    const [event] = game.act('white', { type: 'move', from: [4, 4], to: [4, 5] });
    expect(event).toMatchObject({ capture: { type: 'pawn', square: [4, 5] } });
    expect(game.board[4][5]).toEqual({ side: 'white', type: 'bishop' });
  });

  it('restores Bank Shot after reconnect and captures the first hidden piece along the bounce', () => {
    const game = started(6, true);
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[0][7] = { side: 'black', type: 'king' };
    game.board[7][7] = { side: 'white', type: 'king' };
    game.board[4][2] = { side: 'white', type: 'bishop' };
    game.board[1][1] = { side: 'black', type: 'pawn' };
    game.banned = ['radar', 'watch'];
    game.phase = 'choice';
    game.offered = ['bank-shot', 'expand'];
    pickAndPlay(game, 'white', 'bank-shot', '4,2');
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    expect(restored.view('white').options['4,2']).toContainEqual([0, 2]);
    const [event] = restored.act('white', { type: 'move', from: [4, 2], to: [0, 2] });
    expect(event).toMatchObject({ to: [1, 1], capture: { type: 'pawn', square: [1, 1] } });
    expect(restored.board[1][1]).toEqual({ side: 'white', type: 'bishop' });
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
    afterOffer.act('white', { type: 'pick', id });
    const afterChoice = Match.fromSnapshot(afterOffer.toSnapshot());
    expect(afterChoice.view('white')).toMatchObject({ phase: 'playing', movesUntilPerk: 8, offered: [], hand: [id] });
    expect(afterChoice.view('black').movesUntilPerk).toBe(1);
  });

  it('does not display perk timing before the bans are complete', () => {
    const game = new Match();
    expect(game.view('white').movesUntilPerk).toBeNull();
    game.act('white', { type: 'setup', interval: 4 });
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
    game.act('white', { type: 'pick', id: 'recon' });
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    const events = restored.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    expect(events.at(-2)).toEqual({ type: 'pool-reset', sequence: 1 });
    expect(events.at(-1)).toEqual({ type: 'offer', side: 'black', powers: ['expand', expect.any(String)] });
    expect(new Set(restored.offered).size).toBe(2);
    expect(restored.view('white')).toMatchObject({ pendingResets: 1, offered: [], hand: ['recon'] });
    expect(restored.view('black').pendingResets).toBe(1);
    expect(() => restored.act('black', { type: 'pick', id: 'radar' })).toThrow('That action is not available.');
    pickAndPlay(restored, 'black', 'expand');
    expect(restored.board).toHaveLength(10);
    const again = Match.fromSnapshot(restored.toSnapshot());
    expect(again.view('white').pendingResets).toBe(1);
    expect(again.view('black').pendingResets).toBe(0);
    again.counts.white = 12;
    again.act('black', { type: 'move', from: [2, 5], to: [4, 5] });
    expect(again.view('white')).toMatchObject({ phase: 'choice', pendingResets: 1 });
    expect(again.offered).not.toContain('expand');
  });

  it('keeps the preceding move and gives a lone king two private tactical choices after a full reset', () => {
    const game = started(6, false);
    game.banned = ['expand', 'decoy'];
    game.counts.black = 6;
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][7] = { type: 'king', side: 'white' };
    game.board[7][1] = { type: 'rook', side: 'white' };
    game.board[0][0] = { type: 'king', side: 'black' };
    game.act('white', { type: 'move', from: [7, 1], to: [6, 1] });
    expect(game.board[6][1]?.type).toBe('rook');
    expect(game.offered.slice().sort()).toEqual(['king-radar', 'king-sentry']);
    for (const id of game.offered) {
      const resumed = Match.fromSnapshot(game.toSnapshot());
      expect(resumed.offered).toEqual(game.offered);
      resumed.act('black', { type: 'pick', id });
      expect(resumed.view('black').targets[id]).toEqual([{ value: '0,0', square: [0, 0] }]);
      expect(() => resumed.act('black', { type: 'power', id, target: '7,7' })).toThrow();
      resumed.act('black', { type: 'power', id, target: '0,0' });
      expect(resumed.view('black').notice).toContain(id === 'king-sentry' ? 'b8: rook b2' : 'a7: ');
      expect(resumed.view('white').notice).toBe('');
      expect(resumed.board).toEqual(game.board);
      resumed.act('black', { type: 'move', from: [0, 0], to: [1, 0] });
      expect(resumed.view('black').notice).toBe('');
    }
  });

  it('counts successive resets independently for each chooser even after reconnecting', () => {
    const game = started(6, false);
    game.banned = ['expand', 'decoy'];
    game.counts = { white: 5, black: 6 };
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][7] = { type: 'king', side: 'white' };
    game.board[7][1] = { type: 'queen', side: 'white' };
    game.board[0][0] = { type: 'king', side: 'black' };
    game.act('white', { type: 'move', from: [7, 1], to: [6, 1] });
    pickAndPlay(game, 'black', 'king-sentry', '0,0');
    game.act('black', { type: 'move', from: [0, 0], to: [1, 0] });
    const restored = Match.fromSnapshot(game.toSnapshot());
    expect(restored.view('white')).toMatchObject({ phase: 'choice', pendingResets: 2 });
    expect(restored.view('black')).toMatchObject({ offered: [], pendingResets: 1 });
    restored.act('white', { type: 'pick', id: 'fortify' });
    expect(restored.view('white').pendingResets).toBe(0);
    expect(restored.view('black').pendingResets).toBe(1);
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
    game.act('black', { type: 'pick', id });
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
    expect(game.act('white', { type: 'setup', interval: 6 })).toEqual([{ type: 'setup', side: 'white', interval: 6, fogOfWar: true, initiativeEnabled: true, variant: 'standard', draft: game.draft }]);
    expect(game.act('white', { type: 'ban', id: game.draft[0] })).toEqual([{ type: 'ban', side: 'white', power: game.draft[0] }]);
    game.act('black', { type: 'ban', id: game.draft[1] });
    const before = game.toSnapshot();
    expect(() => game.act('white', { type: 'move', from: [6, 4], to: [3, 4] })).toThrow();
    expect(game.toSnapshot()).toEqual(before);
    const events = game.act('white', { type: 'move', from: [6, 4], to: [4, 4] });
    expect(events).toEqual([{
      type: 'move', side: 'white', from: [6, 4], requested: [4, 4], to: [4, 4], piece: 'pawn', capture: null, promoted: false,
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

  it.each([
    [false, 'Path to d6 was blocked at d4. Captured a rook there.', [4, 3]],
    [true, 'Path to d6 was blocked. Stopped at d3.', [5, 3]],
  ] as const)('tells only the mover where a hidden piece blocked the path (fortified %s)', (fortified, notice, landing) => {
    const game = started(6, true);
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][0] = { side: 'white', type: 'king' };
    game.board[7][3] = { side: 'white', type: 'queen' };
    game.board[4][3] = { side: 'black', type: 'rook', ...(fortified ? { fortified: true } : {}) };
    game.board[0][7] = { side: 'black', type: 'king' };
    expect(game.view('white').board[4][3]).toBeNull();
    const [event] = game.act('white', { type: 'move', from: [7, 3], to: [2, 3] });
    expect(event).toMatchObject({ type: 'move', requested: [2, 3], to: landing });
    expect(game.view('white').notice).toBe(notice);
    expect(game.view('black').notice).toBe('');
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

  it.each(['white', 'black'] as const)('applies quiet and capture promotions before evaluating check for %s', side => {
    const opponent: Side = side === 'white' ? 'black' : 'white';
    const last = side === 'white' ? 0 : 7;
    const from: Square = [side === 'white' ? 1 : 6, 1];
    for (const file of [1, 2]) for (const promotion of promotions) {
      const game = started(6, false);
      game.turn = side;
      game.board = game.board.map(rank => rank.map(() => null));
      game.board[7 - last][7] = { side, type: 'king' };
      game.board[last][7] = { side: opponent, type: 'king' };
      game.board[from[0]][1] = { side, type: 'pawn' };
      if (file === 2) game.board[last][2] = { side: opponent, type: 'rook' };
      const before = game.toSnapshot();
      expect(() => game.act(side, { type: 'move', from, to: [last, file] })).toThrow(/promote/);
      expect(game.toSnapshot()).toEqual(before);
      const [event] = game.act(side, { type: 'move', from, to: [last, file], promotion });
      expect(event).toMatchObject({
        type: 'move', promoted: true, promotion, capture: file === 2 ? { type: 'rook', square: [last, 2] } : null,
      });
      expect(game.board[last][file]).toEqual({ side, type: promotion });
      expect(game.view(opponent).checked).toBe(promotion === 'queen' || promotion === 'rook');
    }
  });

  it('allows a rook underpromotion to avoid stalemate', () => {
    const game = endgame();
    game.board[0][0] = game.board[2][1] = null;
    game.board[1][0] = { type: 'king', side: 'black' };
    game.board[1][2] = { type: 'pawn', side: 'white' };
    const queen = Match.fromSnapshot(game.toSnapshot());
    queen.act('white', { type: 'move', from: [1, 2], to: [0, 2], promotion: 'queen' });
    expect(queen.result?.reason).toBe('stalemate');
    game.act('white', { type: 'move', from: [1, 2], to: [0, 2], promotion: 'rook' });
    expect(game.view('black').options['1,0']).toContainEqual([2, 0]);
  });

  it('promotes an upgraded pawn only at the expanded edge, without creating en passant rights', () => {
    const game = started(6, false);
    game.board = Array.from({ length: 10 }, () => Array(10).fill(null));
    game.board[9][9] = { side: 'white', type: 'king' };
    game.board[0][0] = { side: 'black', type: 'king' };
    game.board[2][4] = { side: 'white', type: 'pawn', upgraded: true };
    expect(() => game.act('white', { type: 'move', from: [2, 4], to: [1, 4], promotion: 'rook' })).toThrow();
    game.act('white', { type: 'move', from: [2, 4], to: [0, 4], promotion: 'rook' });
    expect(game.board[0][4]).toEqual({ type: 'rook', side: 'white' });
  });

  it.each([
    { to: [1, 1], reason: 'checkmate', winner: 'white' },
    { to: [1, 2], reason: 'stalemate', winner: null },
  ] as const)('ends by $reason before offering a due perk', ({ to, reason, winner }) => {
    const game = endgame();
    game.counts = { white: 6, black: 6 };
    game.rewarded.white = 6;
    const events = game.act('white', { type: 'move', from: [2, 1], to: [...to] });
    expect(events.map(event => event.type)).toEqual(['move', 'finished']);
    expect(events[1]).toEqual({ type: 'finished', reason, winner });
    const restored = Match.fromSnapshot(JSON.parse(JSON.stringify(game.toSnapshot())));
    for (const side of ['white', 'black'] as const) {
      expect(restored.view(side)).toMatchObject({ phase: 'over', result: { reason, winner }, options: {}, offered: [] });
    }
    expect(() => restored.act('black', { type: 'move', from: [0, 0], to: [1, 0] })).toThrow();
    expect(restored.toSnapshot()).toEqual(game.toSnapshot());
  });

  it('keeps play open when the king has exactly one escape', () => {
    const game = endgame();
    game.act('white', { type: 'move', from: [2, 1], to: [3, 1] });
    expect(game.view('black')).toMatchObject({ phase: 'playing', result: null, options: { '0,0': [[1, 0]] } });
    game.act('black', { type: 'move', from: [0, 0], to: [1, 0] });
    expect(game.turn).toBe('white');
  });

  it('rejects an unsafe fog-shortened block and accepts a real block against a hidden rook', () => {
    const game = started();
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][4] = { side: 'white', type: 'king' };
    game.board[5][0] = { side: 'white', type: 'rook' };
    game.board[0][7] = { side: 'black', type: 'king' };
    game.board[0][4] = { side: 'black', type: 'rook' };
    game.board[5][2] = { side: 'black', type: 'pawn' };
    const before = game.toSnapshot();
    const view = game.view('white');
    expect(view.checked).toBe(true);
    expect(view.board[0][4]).toBeNull();
    expect(view.options['5,0']).toBeUndefined();
    expect(() => game.act('white', { type: 'move', from: [5, 0], to: [5, 4] })).toThrow();
    expect(game.toSnapshot()).toEqual(before);

    game.board[5][2] = null;
    game.board[5][4] = { side: 'black', type: 'rook' };
    expect(game.view('white').options['5,0']).toContainEqual([5, 7]);
    const [move] = game.act('white', { type: 'move', from: [5, 0], to: [5, 7] });
    expect(move).toMatchObject({ to: [5, 4], capture: { type: 'rook', square: [5, 4] } });
    expect(inCheck(game.board, 'white')).toBe(false);
  });

  describe('an expiring decoy is the only shield against a rook', () => {
    let game: Match;
    beforeAll(() => {
      game = started(6, false);
      game.board = game.board.map(rank => rank.map(() => null));
      game.board[7][4] = { side: 'white', type: 'king' };
      game.board[6][0] = { side: 'white', type: 'pawn' };
      game.board[0][7] = { side: 'black', type: 'king' };
      game.board[0][4] = { side: 'black', type: 'rook' };
      game.board[4][4] = { side: 'black', type: 'pawn', decoy: true, decoyTurns: 1 };
      expect(inCheck(game.board, 'white')).toBe(false);
      const safe = Match.fromSnapshot(game.toSnapshot());
      safe.act('white', { type: 'move', from: [7, 4], to: [7, 3] });
      expect(safe.board[4][4]).toBeNull();
      expect(inCheck(safe.board, 'white')).toBe(false);
    });

    it('excludes pawn moves that leave the king in check at turn end', () => {
      expect(game.view('white').options['6,0']).toBeUndefined();
    });

    it('rejects a pawn move that exposes the king at turn end', () => {
      const attempt = Match.fromSnapshot(game.toSnapshot());
      expect(() => attempt.act('white', { type: 'move', from: [6, 0], to: [5, 0] })).toThrow(/legal|blocked/);
      expect(() => attempt.act('white', { type: 'move', from: [6, 0], to: [4, 0] })).toThrow(/legal|blocked/);
      expect(attempt.toSnapshot()).toEqual(game.toSnapshot());
    });
  });

  it('makes the only reply through smoke playable without revealing the victim', () => {
    const game = started();
    game.board = game.board.map(rank => rank.map(() => null));
    game.board[7][0] = { side: 'white', type: 'king' };
    game.board[6][0] = { side: 'white', type: 'pawn' };
    game.board[6][2] = { side: 'black', type: 'king' };
    game.board[5][0] = { side: 'black', type: 'pawn' };
    game.board[5][1] = { side: 'black', type: 'pawn', concealed: 1 };
    const view = game.view('white');
    expect(view.board[5][1]).toBeNull();
    expect(view.options).toEqual({ '6,0': [[5, 1]] });
    game.act('white', { type: 'move', from: [6, 0], to: [5, 1] });
    expect(game.board[5][1]).toEqual({ side: 'white', type: 'pawn' });
  });

  it('preserves both castling and immediate en passant through expansion and reconnect', () => {
    const game = started();
    game.banned = ['radar', 'watch'];
    const original = game.board;
    game.board = original.map(rank => rank.map(() => null));
    game.board[7][4] = original[7][4];
    game.board[7][7] = original[7][7];
    game.board[0][4] = original[0][4];
    game.board[3][4] = original[6][4];
    game.board[1][3] = original[1][3];
    game.turn = 'black';
    game.act('black', { type: 'move', from: [1, 3], to: [3, 3] });
    game.phase = 'choice';
    game.offered = ['expand'];
    pickAndPlay(game, 'white', 'expand');
    const snapshot = JSON.parse(JSON.stringify(game.toSnapshot()));
    const gameAfterReload = Match.fromSnapshot(snapshot);
    const options = gameAfterReload.view('white').options;
    expect(options['4,5']).toContainEqual([3, 4]);
    expect(options['8,5']).toContainEqual([8, 7]);
    const [capture] = gameAfterReload.act('white', { type: 'move', from: [4, 5], to: [3, 4] });
    expect(capture).toMatchObject({ capture: { type: 'pawn', square: [4, 4] } });
    expect(gameAfterReload.board[4][4]).toBeNull();

    const castle = Match.fromSnapshot(snapshot);
    castle.act('white', { type: 'move', from: [8, 5], to: [8, 7] });
    expect(castle.board[8][6]).toEqual({ side: 'white', type: 'rook' });
    expect(castle.board[8][7]).toEqual({ side: 'white', type: 'king' });
    expect(castle.board[4][4]?.enPassantVulnerable).toBeUndefined();
  });
});
