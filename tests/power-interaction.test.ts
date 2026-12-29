import { describe, expect, it } from 'vitest';
import type { Board, Square } from '../src/game';
import { previewPowerArea, radarOptions, reconcilePowerStage } from '../src/power-interaction';
import { applyPower, boardTargets } from '../src/powerups';

type StageView = Parameters<typeof reconcilePowerStage>[2];
const setup: StageView = { phase: 'setup', host: true, joined: true, side: 'white', turn: 'white', moves: [], banned: [], powerLog: [] };

describe('required power stages', () => {
  it('preserves a deferred ban, including selection and error, on a presence refresh', () => {
    const view = { ...setup, phase: 'ban', online: true } as const;
    const stage = reconcilePowerStage(null, 'room', view)!;
    stage.mode = 'review';
    stage.ban = 'scout';
    stage.error = 'Retry this choice.';

    const polled = { ...view, online: false };
    expect(reconcilePowerStage(stage, 'room', polled)).toBe(stage);
    expect(stage).toMatchObject({ mode: 'review', ban: 'scout', error: 'Retry this choice.' });
  });

  it('opens a new required stage only for the acting seat', () => {
    expect(reconcilePowerStage(null, 'room', { ...setup, side: 'black', joined: false })).toMatchObject({ kind: 'setup' });
    expect(reconcilePowerStage(null, 'room', { ...setup, host: false })).toBeNull();
    const setupStage = reconcilePowerStage(null, 'room', setup);
    const ban: StageView = { ...setup, phase: 'ban' };
    expect(reconcilePowerStage(null, 'room', { ...ban, joined: false })).toBeNull();
    expect(reconcilePowerStage(setupStage, 'room', ban)).toMatchObject({ kind: 'ban', mode: 'dialog', ban: null });
    expect(reconcilePowerStage(null, 'room', { ...ban, side: 'black' })).toBeNull();
    expect(reconcilePowerStage(null, 'room', { ...ban, side: 'black', banned: ['scout'] })).toMatchObject({ kind: 'ban', mode: 'dialog' });
    expect(reconcilePowerStage(null, 'room', { ...setup, phase: 'choice', turn: 'black' })).toBeNull();
  });

  it('resets a dismissed offer for another move or room, even with the same offered cards', () => {
    const offer = { ...setup, phase: 'choice', offered: ['scout', 'watch'] } as const;
    const stage = reconcilePowerStage(null, 'room', offer)!;
    stage.mode = 'review';
    expect(reconcilePowerStage(stage, 'room', offer)).toBe(stage);
    const later: StageView = { ...offer, moves: [{ side: 'black', from: null, to: null }] };
    expect(reconcilePowerStage(stage, 'room', later)).toMatchObject({ kind: 'choice', mode: 'dialog' });
    expect(reconcilePowerStage(stage, 'another-room', offer)).toMatchObject({ kind: 'choice', mode: 'dialog' });
  });

  it('keeps a card being played across polls and starts a fresh hand after each play or move', () => {
    const turn: StageView = { ...setup, phase: 'playing' };
    expect(reconcilePowerStage(null, 'room', { ...turn, turn: 'black' })).toBeNull();
    const stage = reconcilePowerStage(null, 'room', turn)!;
    expect(stage).toMatchObject({ kind: 'play', mode: 'hand' });
    stage.mode = 'target';
    expect(reconcilePowerStage(stage, 'room', turn)).toBe(stage);
    const played: StageView = { ...turn, powerLog: [{ type: 'play', side: 'white', power: 'recon', afterMove: 0 }] };
    expect(reconcilePowerStage(stage, 'room', played)).toMatchObject({ kind: 'play', mode: 'hand' });
    expect(reconcilePowerStage(stage, 'room', played)).not.toBe(stage);
  });
});

function state(size: number) {
  const board: Board = Array.from({ length: size }, () => Array.from({ length: size }, () => null));
  return { board, captured: [], reveal: new Set<string>(), message: '' };
}

describe('power previews', () => {
  it.each([
    { id: 'scout', square: [0, 0], size: 8, count: 4 },
    { id: 'watch', square: [4, 4], size: 8, count: 25 },
    { id: 'watch', square: [9, 8], size: 10, count: 12 },
    { id: 'crossroads', square: [11, 10], size: 12, count: 23 },
  ] as const)('matches the server reveal for $id at $square on a $size×$size board', ({ id, size, square, count }) => {
    const match = state(size);
    match.board[square[0]][square[1]] = { side: 'white', type: 'pawn' };
    const choices = boardTargets(id, match, 'white');
    const choice = choices.find(({ value }) => value === square.join(','))!;
    const shown = previewPowerArea(id, size, choice, choices);
    expect(shown.size).toBe(count);
    expect(shown).toEqual(applyPower(match, 'white', id, choice.value).reveal);
    if (id === 'crossroads') {
      expect([...shown].every(key => key.startsWith(`${square[0]},`) || key.endsWith(`,${square[1]}`))).toBe(true);
    }
    expect(match.reveal.size).toBe(0);
  });

  it.each([8, 10])('maps %i-wide Radar boards to four correctly oriented quadrants', size => {
    const match = state(size);
    const choices = boardTargets('radar', match, 'black');
    const white = radarOptions(choices, 'white');
    const black = radarOptions(choices, 'black');
    expect(white.map(({ label }) => label)).toEqual(['Northwest', 'Northeast', 'Southwest', 'Southeast']);
    expect(black.map(({ label, position }) => [label, position])).toEqual([
      ['Southeast', 'Top left'], ['Southwest', 'Top right'], ['Northeast', 'Bottom left'], ['Northwest', 'Bottom right'],
    ]);
    const topLeft = choices.find(({ value }) => value === black[0].value)!;
    const selected = previewPowerArea('radar', size, topLeft, choices);
    const farCorner: Square = [size - 1, size - 1];
    expect(selected.size).toBe(size * size / 4);
    expect(selected.has(farCorner.join(','))).toBe(true);
    expect(selected.has('0,0')).toBe(false);
    match.board[farCorner[0]][farCorner[1]] = { side: 'white', type: 'pawn' };
    const result = applyPower(match, 'black', 'radar', topLeft.value);
    expect(result.message).toBe('Radar: 1 enemy piece in the southeast quadrant.');
    expect(result.reveal.size).toBe(0);
  });
});
