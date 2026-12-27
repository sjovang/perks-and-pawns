import { describe, expect, it } from 'vitest';
import { decide } from '../src/computer';
import { Match } from '../src/online-match';
import { Practice, practiceKey } from '../src/practice';

function slot() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  };
}

const setup = { type: 'setup', interval: 6, variant: 'chess960' } as const;

async function playComputer(game: Practice) {
  const decision = game.decision()!;
  await game.act(decision.view.side, decide(decision));
}

describe('browser practice', () => {
  it.each(['white', 'black'] as const)('resumes both bans and the opening turn as %s without changing settings', async side => {
    const storage = slot();
    const initial = Practice.create(storage, side);
    await initial.act(side, setup, 'Hard');
    const first = Practice.resume(storage)!;
    expect(first.view()).toEqual(initial.view());
    expect(first.view()).toMatchObject({ side, rated: false, variant: 'chess960', phase: 'ban' });
    expect(first.difficulty).toBe('Hard');
    if (side === 'black') await playComputer(first);
    expect(first.decision()).toBeNull();
    const { draft, banned } = first.view();
    await first.act(side, { type: 'ban', id: draft.find(id => !banned.includes(id))! });
    const second = Practice.resume(storage)!;
    expect(second.decision()?.difficulty).toBe('Hard');
    await playComputer(second);
    const ready = Practice.resume(storage)!;
    expect(ready.decision()).toBeNull();
    expect(new Set(ready.view().banned).size).toBe(2);
    expect(ready.view().turn).toBe(side);
    if (side === 'black') expect(ready.view().moves).toEqual([{ side: 'white', from: null, to: null }]);
    await ready.act(side, { type: 'concede' });
    expect(ready.view().phase).toBe('over');
    expect(ready.decision()).toBeNull();
    expect(Practice.resume(storage)).toBeNull();
  });

  it('commits only successful saves and rejects superseded tabs and late computer replies', async () => {
    const storage = slot();
    const first = Practice.create(storage, 'black');
    await first.act('black', setup);
    const replacement = Practice.create(storage, 'white');
    expect(replacement.replacing).toBe(true);
    expect(Practice.resume(storage)?.id).toBe(first.id);
    const write = storage.setItem;
    storage.setItem = () => { throw new Error('Out of space'); };
    await expect(replacement.act('white', setup)).rejects.toThrow('Out of space');
    expect(replacement.view().phase).toBe('setup');
    expect(Practice.resume(storage)?.id).toBe(first.id);
    storage.setItem = write;
    await replacement.act('white', setup);
    await expect(playComputer(first)).rejects.toThrow('another tab');
    expect(Practice.resume(storage)?.id).toBe(replacement.id);
    const secondTab = Practice.resume(storage)!;
    await replacement.act('white', { type: 'ban', id: replacement.view().draft[0] });
    await expect(secondTab.act('white', { type: 'ban', id: secondTab.view().draft[1] })).rejects.toThrow('another tab');
    await playComputer(replacement);
    await replacement.act('white', { type: 'move', from: [6, 3], to: [4, 3] });
    const pending = replacement.decision()!;
    await replacement.act('white', { type: 'concede' });
    await expect(replacement.act('black', decide(pending))).rejects.toThrow();
    expect(Practice.resume(storage)).toBeNull();
  });

  it('rejects incompatible saves without silently replacing them', () => {
    const storage = slot();
    storage.setItem(practiceKey, '{"version":999}');
    expect(() => Practice.resume(storage)).toThrow('unsupported');
    expect(Practice.create(storage).replacing).toBe(true);
    expect(storage.getItem(practiceKey)).toBe('{"version":999}');
  });

  it.each([false, true])('resolves a fogged computer promotion when the far square is blocked: %s', async blocked => {
    const storage = slot();
    await Practice.create(storage, 'black').act('black', setup);
    const save = JSON.parse(storage.getItem(practiceKey)!);
    const match = new Match();
    match.phase = 'playing';
    match.board = match.board.map(rank => rank.map(() => null));
    match.board[0][0] = { side: 'black', type: 'king' };
    match.board[7][7] = { side: 'white', type: 'king' };
    match.board[2][4] = { side: 'white', type: 'pawn', upgraded: true };
    if (blocked) match.board[0][4] = { side: 'black', type: 'rook' };
    storage.setItem(practiceKey, JSON.stringify({ ...save, snapshot: match.toSnapshot() }));
    const game = Practice.resume(storage)!;
    expect(game.decision()?.view.options['2,4']).toContainEqual([0, 4]);
    await playComputer(game);
    expect(game.view().moves[0].to).toBe(blocked ? 'e7' : null);
    const board = JSON.parse(storage.getItem(practiceKey)!).snapshot.board;
    expect(board[blocked ? 1 : 0][4].type).toBe(blocked ? 'pawn' : 'queen');
  });

  it('recomputes the view after a computer perk, resumes its regular move and answers a draw outside its turn', async () => {
    const storage = slot();
    const initial = Practice.create(storage, 'black');
    await initial.act('black', setup);
    const save = JSON.parse(storage.getItem(practiceKey)!);
    const match = new Match();
    match.phase = 'choice';
    match.offered = ['recon', 'expand'];
    match.counts = { white: 18, black: 18 };
    match.rewarded = { white: 18, black: 18 };
    const events = Array.from({ length: 36 }, (_, i) => ({
      type: 'move', from: [6, 0], to: [5, 0], side: i % 2 ? 'black' : 'white',
    }));
    storage.setItem(practiceKey, JSON.stringify({ ...save, snapshot: match.toSnapshot(), events }));
    const choice = Practice.resume(storage)!;
    expect(choice.view().offered).toEqual([]);
    expect(choice.decision()!.view.board[7][0]).toBeTruthy();
    expect(choice.decision()!.view.board[0][0]).toBeNull();
    await playComputer(choice);
    const move = Practice.resume(storage)!;
    expect(move.view().powerUses).toEqual([{ side: 'white', power: 'recon', afterMove: 36 }]);
    expect(move.view().board[7][0]).toBeNull();
    expect(move.decision()!.view.board[0][0]).toBeTruthy();
    await playComputer(move);
    expect(move.decision()).toBeNull();
    await move.act('black', { type: 'offer-draw' });
    const pending = Practice.resume(storage)!;
    expect(pending.view().options).toEqual({});
    expect(pending.decision()?.view.turn).toBe('black');
    await playComputer(pending);
    expect(pending.view().drawOffer).toBeNull();
    expect(pending.decision()).toBeNull();
    expect(pending.view().moves).toHaveLength(37);
  });
});
