import type { PlayerView } from '../server/store';
import type { Side, Square } from './game';
import { crossroadsSquares, type PowerId } from './powerups';

type StageView = Pick<PlayerView, 'side' | 'host' | 'phase' | 'joined' | 'turn' | 'moves' | 'banned'>;

export type PowerStage = {
  key: string;
  kind: 'setup' | 'ban' | 'choice';
  mode: 'dialog' | 'review' | 'target';
  ban: PowerId | null;
  pending: boolean;
  error: string;
};

export function reconcilePowerStage(current: PowerStage | null, room: string | null, view: StageView): PowerStage | null {
  const { banned, host, joined, moves, phase, side, turn } = view;
  if (!room) return null;
  if (!(phase === 'setup' && host || joined && (
    phase === 'ban' && side === (banned.length ? 'black' : 'white') ||
    phase === 'choice' && side === turn))) return null;

  // Every move has a log entry, even if both coordinates are hidden by fog.
  const round = phase === 'choice' ? moves.length : phase === 'ban' ? banned.length : 0;
  const key = `${room}:${side}:${phase}:${round}`;
  return current?.key === key ? current : { key, kind: phase, mode: 'dialog', ban: null, pending: false, error: '' };
}

export type BoardPowerTarget = { square: Square; value: string };
export type AreaPower = 'scout' | 'watch' | 'radar' | 'crossroads';

export function isAreaPower(id: PowerId | null): id is AreaPower {
  return id === 'scout' || id === 'watch' || id === 'radar' || id === 'crossroads';
}

const quadrants = ['Northwest', 'Northeast', 'Southwest', 'Southeast'];
const positions = ['Top left', 'Top right', 'Bottom left', 'Bottom right'];

export function radarOptions(targets: readonly BoardPowerTarget[], side: Side) {
  const allowed = new Set(targets.map(({ value }) => value));
  const order = side === 'black' ? [3, 2, 1, 0] : [0, 1, 2, 3];
  return order.flatMap((quadrant, index) => {
    const value = String(quadrant);
    return allowed.has(value) ? [{ value, label: quadrants[quadrant], position: positions[index] }] : [];
  });
}

export function previewPowerArea(
  id: AreaPower, size: number, choice: BoardPowerTarget, targets: readonly BoardPowerTarget[],
): Set<string> {
  if (id === 'radar') {
    return new Set(targets.filter(({ value }) => value === choice.value).map(({ square }) => square.join(',')));
  }
  if (id === 'crossroads') return crossroadsSquares(size, choice.square);
  const result = new Set<string>();
  const [row, col] = choice.square;
  const radius = id === 'scout' ? 1 : 2;
  for (let r = Math.max(0, row - radius); r <= Math.min(size - 1, row + radius); r++) {
    for (let c = Math.max(0, col - radius); c <= Math.min(size - 1, col + radius); c++) result.add(`${r},${c}`);
  }
  return result;
}
