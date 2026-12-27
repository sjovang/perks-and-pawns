import { completeMove, hasLegalMove, inCheck, legalMoves, other, resolveMove, type Board, type MoveInput, type Side, type Square } from './game';
import type { CapturedPawn, PowerId } from './powerups';

type Position = { board: Board; turn: Side; captured: CapturedPawn[]; banned: PowerId[] };
export type DrawHistory = {
  positions: Record<string, number>;
  last: string;
  halfmoves: number;
  resetPending?: boolean;
  trackingFrom?: number;
};
export type ClaimReason = 'threefold' | 'fifty-move';
export type Result = {
  winner: Side | null;
  reason: ClaimReason | 'checkmate' | 'stalemate' | 'dead-position' | 'fivefold' | 'seventy-five-move' |
    'no-mating-potential' | 'concession' | 'resignation' | 'agreement';
};

export function positionKey({ board, turn, captured, banned }: Position): string {
  const pieces = [];
  const enPassant = [];
  const rights = [];
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const p = board[r][c];
    if (!p) continue;
    pieces.push([r, c, p.side, p.type, !!p.upgraded, p.ability, !!p.fortified, p.decoy ? p.decoyTurns ?? 2 : null]);
    if (p.castleEligible && p.type === 'rook' && board[r].some(k => k?.side === p.side && k.type === 'king' && k.castleEligible)) {
      rights.push([r, c]);
    }
    if (p.enPassantVulnerable && p.side !== turn && p.type === 'pawn') {
      const row = r + (turn === 'white' ? -1 : 1);
      for (const file of [c - 1, c + 1]) {
        const pawn = board[r][file];
        if (pawn?.side === turn && pawn.type === 'pawn' && !board[row]?.[c] &&
            legalMoves(board, r, file).some(([mr, mc]) => mr === row && mc === c)) enPassant.push([r, file, c]);
      }
    }
  }
  const reserves = banned.includes('sub') ? [] : captured.map(p => `${p.side}:${p.square}`).sort();
  return JSON.stringify([board.length, turn, pieces, rights, enPassant, reserves]);
}

export function startHistory(position: Position): DrawHistory {
  const last = positionKey(position);
  return { positions: { [last]: 1 }, last, halfmoves: 0 };
}

export function recordPower(history: DrawHistory, id: PowerId) {
  if (id === 'sub' || id === 'field-promotion') history.resetPending = true;
}

/** Resolve once on the true board, then record only the settled position. */
export function playMove(position: Position, history: DrawHistory, input: MoveInput, fog?: ReadonlySet<string>) {
  const { board, turn, captured } = position;
  const { from, to, promotion } = input;
  const valid = (square: Square) => Array.isArray(square) && square.length === 2 &&
    square.every(n => Number.isInteger(n) && n >= 0 && n < board.length);
  if (!valid(from) || !valid(to)) throw new Error('Invalid square.');
  if (board[from[0]][from[1]]?.side !== turn) throw new Error('Invalid piece.');
  const destination = fog ? resolveMove(board, from, to, fog) : to;
  if (!destination) throw new Error('Move blocked. Choose another move.');
  const move = completeMove(board, { from, to: destination, promotion });
  if (move.capture?.piece.type === 'pawn' && !move.capture.piece.decoy) {
    captured.push({ side: move.capture.piece.side, square: move.capture.square });
  }
  position.turn = other(turn);
  history.halfmoves = history.resetPending || move.capture || move.piece.type === 'pawn' ? 0 : history.halfmoves + 1;
  delete history.resetPending;
  history.last = positionKey(position);
  history.positions[history.last] = (history.positions[history.last] ?? 0) + 1;
  return { move, destination };
}

export function claimDraw(position: Position, history: DrawHistory, intended?: MoveInput, fog?: ReadonlySet<string>): ClaimReason {
  if (intended) {
    const copy = structuredClone(history);
    playMove({ ...position, board: structuredClone(position.board), captured: [...position.captured] }, copy, intended, fog);
    history = copy;
  }
  if (history.halfmoves >= 100 && !history.resetPending) return 'fifty-move';
  if (history.positions[history.last] >= 3 && (intended || history.last === positionKey(position))) return 'threefold';
  throw new Error('No draw claim is available.');
}

// Only rule out mate when even cooperation and future unbanned powers cannot help.
function couldMate({ board, captured, banned }: Position, side: Side): boolean {
  const material = board.flatMap((rank, r) => rank.flatMap((piece, c) =>
    piece && piece.type !== 'king' && !piece.decoy ? [{ ...piece, color: (r + c) % 2 }] : []));
  const reserves = !banned.includes('sub') && captured.length > 0;
  if (reserves && captured.some(p => p.side === side)) return true;
  if (!material.some(p => p.side === side)) return false;
  if (reserves || !banned.includes('decoy') || board.some(rank => rank.some(p => p?.decoy))) return true;
  if (material.length === 1 && material[0].type === 'knight') return !!material[0].ability || !banned.includes('leap');
  if (material.every(p => p.type === 'bishop' && p.color === material[0].color && !p.ability)) return !banned.includes('detour');
  return true;
}

export function resignation(position: Position, side: Side, reason: 'concession' | 'resignation'): Result {
  const winner = other(side);
  return couldMate(position, winner) ? { winner, reason } : { winner: null, reason: 'no-mating-potential' };
}

export function adjudicate(position: Position, history: DrawHistory): Result | null {
  const { board, turn } = position;
  if (!hasLegalMove(board, turn)) {
    return inCheck(board, turn) ? { winner: other(turn), reason: 'checkmate' } : { winner: null, reason: 'stalemate' };
  }
  if (!couldMate(position, 'white') && !couldMate(position, 'black')) return { winner: null, reason: 'dead-position' };
  if (history.positions[history.last] >= 5) return { winner: null, reason: 'fivefold' };
  if (history.halfmoves >= 150) return { winner: null, reason: 'seventy-five-move' };
  return null;
}

export function canOfferDraw(completed: number, rewarded: number, interval: number) {
  return completed >= interval * 3 && rewarded >= interval * 3;
}
