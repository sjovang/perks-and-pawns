import { INITIAL_BOARD_SIZE, type Promotion, type Side } from './game';
import type { MatchEvent, MoveEvent, recoverMovePieces } from './online-match';
import { squareName, type PowerId } from './powerups';

export type HistoryEvent = Extract<MatchEvent, { type: 'setup' | 'move' | 'power' }>;
export type MoveLogEntry = {
  side: Side; from: string | null; to: string | null;
  piece?: MoveEvent['piece'];
  promotion?: Promotion; castled?: boolean;
  captureSquare?: string; capturedType?: NonNullable<MoveEvent['capture']>['type'];
};
export type PowerLogEntry = { side: Side; power: PowerId; afterMove: number };

export function gameLog(events: HistoryEvent[], side: Side, legacyPieces?: ReturnType<typeof recoverMovePieces>) {
  const moves: MoveLogEntry[] = [];
  const powerUses: PowerLogEntry[] = [];
  let boardSize = INITIAL_BOARD_SIZE;
  for (const event of events) {
    if (event.type === 'setup') continue;
    if (event.type === 'power') {
      powerUses.push({ side: event.side, power: event.power, afterMove: moves.length });
      if (event.power === 'expand') boardSize += 2;
      continue;
    }
    const own = event.side === side;
    const fromVisible = own || event.opponentVisibility?.from;
    const toVisible = own || event.opponentVisibility?.to;
    const captured = event.capture && (own || event.capture.side === side) ? event.capture : null;
    const piece = event.piece ?? legacyPieces?.[moves.length] ?? (event.promoted ? 'pawn' : event.castled ? 'king' : undefined);
    moves.push({
      side: event.side,
      from: fromVisible ? squareName(boardSize, ...event.from) : null,
      to: toVisible || captured ? squareName(boardSize, ...event.to) : null,
      ...(piece && (fromVisible || toVisible) ? { piece } : {}),
      ...(event.promoted && toVisible ? { promotion: event.promotion ?? 'queen' } : {}),
      ...(event.castled && (own || (event.opponentVisibility?.from && event.opponentVisibility.to)) ? { castled: true } : {}),
      // Capture feedback describes the piece taken or lost, never the hidden attacker.
      ...(captured ? { captureSquare: squareName(boardSize, ...captured.square), capturedType: captured.type } : {}),
    });
  }
  return { moves, powerUses };
}
