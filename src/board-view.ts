import type { ConfirmedMove, PlayerView } from '../server/store';
import type { Piece, Side, Square } from './game';
import { squareName } from './powerups';

export function orientedIndex(index: number, size: number, side: Side): number {
  return side === 'black' ? size - 1 - index : index;
}

export function stepBoardFocus(square: Square, direction: Square, size: number, side: Side): Square {
  const sign = side === 'black' ? -1 : 1;
  return [
    Math.max(0, Math.min(size - 1, square[0] + direction[0] * sign)),
    Math.max(0, Math.min(size - 1, square[1] + direction[1] * sign)),
  ];
}

export function resizeBoardFocus(square: Square, previousSize: number, size: number): Square {
  const border = (size - previousSize) / 2;
  return [
    Math.max(0, Math.min(size - 1, square[0] + border)),
    Math.max(0, Math.min(size - 1, square[1] + border)),
  ];
}

type Badge = { mark: string; description: string };
const abilities: Record<NonNullable<Piece['ability']>, Badge> = {
  'knight-leap': { mark: 'L', description: "Knight's Leap: can move one square orthogonally until it moves." },
  'long-march': { mark: 'M', description: 'Long March: can jump over one friendly piece until it moves.' },
  'diagonal-shift': { mark: 'X', description: 'Diagonal Shift: can move one square diagonally until it moves.' },
  'bishop-detour': { mark: 'B', description: "Bishop's Detour: can move or capture one square straight until it moves." },
  'bishop-bank': { mark: 'K', description: 'Bank Shot: can bounce a diagonal move off one board edge until it moves.' },
  'pawn-backstrike': { mark: 'R', description: 'Backstrike: can capture one square diagonally backward until it moves.' },
};

function opposingMoves(count: number): string {
  return `${count} opposing ${count === 1 ? 'move' : 'moves'}`;
}

export function pieceBadges(piece: Piece | null, owner: Side): Badge[] {
  if (!piece || piece.side !== owner) return [];
  const badges: Badge[] = [];
  if (piece.upgraded) badges.push({ mark: 'U', description: 'Über-pawn: can advance two squares or capture two squares diagonally if the path is clear.' });
  if (piece.ability) badges.push(abilities[piece.ability]);
  if (piece.fortified) badges.push({ mark: 'F', description: 'Fortify: protected from capture until your next turn.' });
  if (piece.concealed) badges.push({ mark: 'S', description: `Smoke Screen: concealed for ${opposingMoves(piece.concealed)} or until it moves.` });
  if (piece.decoy) badges.push({ mark: 'D', description: `Decoy: cannot move; expires after ${opposingMoves(piece.decoyTurns ?? 2)}.` });
  return badges;
}

export function sameSquare(a: Square | undefined, b: Square): boolean {
  return a?.[0] === b[0] && a[1] === b[1];
}

export function shortenedLanding(move: ConfirmedMove, requested: Square): string {
  return move.castled || sameSquare(move.to, requested) ? '' : `Move stopped at ${squareName(move.boardSize, ...move.to)}.`;
}

type FeedbackView = Pick<PlayerView, 'side' | 'board' | 'moves' | 'powerLog' | 'result'>;
type CaptureValue = 1 | 3 | 5 | 9;
const captureValues: Record<NonNullable<PlayerView['moves'][number]['capturedType']>, CaptureValue | undefined> = {
  pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: undefined,
};
type MatchFeedback = {
  move?: 'capture' | 'move'; outcome?: 'draw' | 'win' | 'loss';
  impact?: { square: Square; value: CaptureValue };
};

export function matchFeedback(before: FeedbackView | null, after: FeedbackView): MatchFeedback {
  const move = before && after.moves.length === before.moves.length + 1 ? after.moves.at(-1) : undefined;
  const result = before && !before.result ? after.result : null;
  let impact: MatchFeedback['impact'];
  if (move?.captureSquare && before?.board.length === after.board.length
    && !after.powerLog.some(entry => entry.type === 'play' && entry.afterMove === after.moves.length)) {
    const size = after.board.length;
    for (let row = 0; row < size && !impact; row++) {
      for (let col = 0; col < size; col++) {
        if (squareName(size, row, col) === move.captureSquare) {
          impact = { square: [row, col], value: (move.capturedType && captureValues[move.capturedType]) ?? 1 };
          break;
        }
      }
    }
  }
  return {
    move: move ? (move.captureSquare ? 'capture' : 'move') : undefined,
    outcome: result ? (result.winner === null ? 'draw' : result.winner === after.side ? 'win' : 'loss') : undefined,
    impact,
  };
}

export function canAnimateLanding(
  move: ConfirmedMove,
  before: { size: number; side: Side; moveCount: number },
  after: Pick<PlayerView, 'side' | 'board' | 'moves'>,
): boolean {
  const [row, col] = move.to;
  const last = after.moves.at(-1);
  return before.size === move.boardSize && after.board.length === move.boardSize
    && after.side === before.side && after.moves.length === before.moveCount + 1
    && last?.side === before.side && last.from === squareName(move.boardSize, ...move.from)
    && last.to === squareName(move.boardSize, ...move.to)
    && after.board[row]?.[col]?.side === before.side;
}
