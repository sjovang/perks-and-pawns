import { describe, expect, it } from 'vitest';
import { decide, difficulties } from '../src/computer';
import { Match } from '../src/online-match';
import { eligiblePowers } from '../src/powerups';

function position(fogOfWar = false) {
  const match = new Match();
  match.phase = 'playing';
  match.fogOfWar = fogOfWar;
  match.board = match.board.map(rank => rank.map(() => null));
  match.board[0][0] = { side: 'black', type: 'king' };
  match.board[7][7] = { side: 'white', type: 'king' };
  return match;
}

describe('computer decisions', () => {
  it('varies on Easy, grabs material on Medium and sees the recapture on Hard', () => {
    const match = position();
    match.board[5][3] = { side: 'white', type: 'queen' };
    match.board[2][3] = { side: 'black', type: 'rook' };
    match.board[2][0] = { side: 'black', type: 'rook' };
    match.board[5][5] = { side: 'black', type: 'knight' };
    const view = match.view('white');
    const before = structuredClone(view);
    const easy = (n: number) => decide({ view, difficulty: 'Easy' }, () => n);
    expect(easy(0)).not.toEqual(easy(0.4));
    expect(decide({ view, difficulty: 'Medium' }, () => 0)).toMatchObject({ type: 'move', to: [2, 3] });
    expect(decide({ view, difficulty: 'Hard' }, () => 0)).toMatchObject({ type: 'move', to: [5, 5] });
    expect(view).toEqual(before);
  });

  it.each(difficulties)('%s cannot distinguish unseen pieces and submits the visible attempt', difficulty => {
    const match = position(true);
    match.board[7][3] = { side: 'white', type: 'rook' };
    match.board[2][3] = { side: 'black', type: 'pawn' };
    const view = match.view('white');
    match.board[2][3] = { side: 'black', type: 'knight' };
    const changed = match.view('white');
    expect(changed).toEqual(view);
    expect(decide({ view, difficulty }, () => 0.45)).toEqual(decide({ view: changed, difficulty }, () => 0.45));
    const attempt = decide({ view: { ...view, options: { '7,3': [[0, 3]] } }, difficulty });
    expect(match.act('white', attempt)[0]).toMatchObject({ type: 'move', requested: [0, 3], to: [2, 3] });
  });

  it.each(difficulties)('%s escapes check, promotes and can castle onto the original rook', difficulty => {
    const match = position();
    match.board[7][0] = { side: 'black', type: 'rook' };
    const checked = match.view('white');
    expect(checked.checked).toBe(true);
    match.act('white', decide({ view: checked, difficulty }));
    expect(match.view('white').checked).toBe(false);

    const pawn = position();
    pawn.board[1][5] = { side: 'white', type: 'pawn' };
    const promotion = decide({ view: pawn.view('white'), difficulty }, () => 0.9);
    expect(pawn.act('white', promotion)[0]).toMatchObject({ type: 'move', promoted: true });

    const castle = position();
    castle.board[7][4] = { side: 'white', type: 'king', castleEligible: true };
    castle.board[7][7] = { side: 'white', type: 'rook', castleEligible: true };
    const view = castle.view('white');
    view.options = { '7,4': [[7, 7]] };
    expect(castle.act('white', decide({ view, difficulty }))[0]).toMatchObject({ castled: true });
  });

  it('can activate every offered target type and move on the resulting board', () => {
    const match = new Match();
    match.phase = 'choice';
    match.board[3][3] = { side: 'white', type: 'pawn' };
    match.captured = [{ side: 'white', square: [4, 0] }];
    const cards = eligiblePowers({ board: match.board, captured: match.captured, reveal: new Set(), message: '' }, 'white', []);
    for (const id of [...cards, 'pawn-radar', 'knight-sentry'] as const) {
      const game = Match.fromSnapshot({ ...match.toSnapshot(), offered: [id], fogOfWar: cards.includes(id) });
      const action = decide({ view: game.view('white'), difficulty: 'Hard' });
      expect(game.act('white', action)[0]).toMatchObject({ type: 'power', power: id });
      const view = game.view('white');
      if (id === 'expand') expect(view.board).toHaveLength(10);
      expect(game.act('white', decide({ view, difficulty: 'Hard' }))[0].type).toBe('move');
    }
  });
});
