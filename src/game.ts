export type Side = 'white' | 'black';
export const pieceTypes = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'] as const;
export type PieceType = typeof pieceTypes[number];
export function isPieceType(value: unknown): value is PieceType {
  return pieceTypes.some(type => type === value);
}
export type Piece = {
  side: Side;
  type: PieceType;
  upgraded?: boolean;
  ability?: 'knight-leap' | 'long-march' | 'diagonal-shift' | 'bishop-detour' | 'bishop-bank' | 'pawn-backstrike';
  fortified?: boolean;
  decoy?: boolean;
  decoyTurns?: number;
  concealed?: number;
  castleEligible?: boolean;
  enPassantVulnerable?: boolean;
};
export type Board = (Piece | null)[][];
export type Square = [number, number];
export type Promotion = Exclude<PieceType, 'king' | 'pawn'>;
export const promotions: readonly Promotion[] = ['queen', 'rook', 'bishop', 'knight'];
export function isPromotion(value: unknown): value is Promotion {
  return promotions.some(type => type === value);
}
export type MoveInput = { from: Square; to: Square; promotion?: Promotion };
export const other = (side: Side): Side => side === 'white' ? 'black' : 'white';

export type Variant = 'standard' | 'chess960';
export const INITIAL_BOARD_SIZE = 8;

export const STANDARD_BACK_RANK: readonly PieceType[] = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
const inside = (board: Board, r: number, c: number) => r >= 0 && r < board.length && c >= 0 && c < board.length;
const diagonal = [[-1,-1],[-1,1],[1,-1],[1,1]];

export function boardBorder(boardSize: number): number {
  return (boardSize - INITIAL_BOARD_SIZE) / 2;
}

export function pawnStartRow(boardSize: number, side: Side): number {
  const offset = boardBorder(boardSize) + 1;
  return side === 'white' ? boardSize - 1 - offset : offset;
}

/**
 * Draws one of the 960 Fischer Random back ranks with equal probability:
 * bishops on opposite-coloured squares and the king somewhere between the rooks.
 */
export function chess960BackRank(random = Math.random): PieceType[] {
  const rank: (PieceType | null)[] = Array(INITIAL_BOARD_SIZE).fill(null);
  const pick = (files: number[]) => files[Math.floor(random() * files.length)];
  const empty = () => rank.flatMap((piece, file) => piece ? [] : [file]);
  rank[pick([0, 2, 4, 6])] = 'bishop';
  rank[pick([1, 3, 5, 7])] = 'bishop';
  rank[pick(empty())] = 'queen';
  rank[pick(empty())] = 'knight';
  rank[pick(empty())] = 'knight';
  const [left, middle, right] = empty();
  rank[left] = 'rook';
  rank[middle] = 'king';
  rank[right] = 'rook';
  return rank as PieceType[];
}

export function isChess960BackRank(rank: readonly PieceType[]): boolean {
  const files = (type: PieceType) => rank.flatMap((piece, file) => piece === type ? [file] : []);
  const [bishopA, bishopB] = files('bishop');
  const [rookA, rookB] = files('rook');
  const [king] = files('king');
  return rank.length === INITIAL_BOARD_SIZE && files('bishop').length === 2 && files('rook').length === 2 &&
    files('knight').length === 2 && files('queen').length === 1 && files('king').length === 1 &&
    (bishopA + bishopB) % 2 === 1 && rookA < king && king < rookB;
}

export function chess960BackRanks(): Iterable<PieceType[]> {
  function* visit(rank: PieceType[], remaining: readonly PieceType[]): Generator<PieceType[]> {
    if (!remaining.length) {
      if (isChess960BackRank(rank)) yield rank;
      return;
    }
    for (const piece of new Set(remaining)) {
      const next = [...remaining];
      next.splice(next.indexOf(piece), 1);
      yield* visit([...rank, piece], next);
    }
  }
  return visit([], STANDARD_BACK_RANK);
}

/** Both sides mirror the same back rank, as Chess960 requires. */
export function initialBoard(backRank: readonly PieceType[] = STANDARD_BACK_RANK): Board {
  const board: Board = Array.from({ length: INITIAL_BOARD_SIZE }, () => Array(INITIAL_BOARD_SIZE).fill(null));
  for (let c = 0; c < INITIAL_BOARD_SIZE; c++) {
    board[0][c] = { side: 'black', type: backRank[c], ...(backRank[c] === 'king' || backRank[c] === 'rook' ? { castleEligible: true } : {}) };
    board[1][c] = { side: 'black', type: 'pawn' };
    board[6][c] = { side: 'white', type: 'pawn' };
    board[7][c] = { side: 'white', type: backRank[c], ...(backRank[c] === 'king' || backRank[c] === 'rook' ? { castleEligible: true } : {}) };
  }
  return board;
}

function bishopBankPaths(board: Board, row: number, col: number): Square[][] {
  return diagonal.map(([dr, dc]) => {
    const path: Square[] = [];
    let bounced = false;
    let r = row + dr, c = col + dc;
    while (inside(board, r, c)) {
      path.push([r, c]);
      if (board[r][c]) break;
      const rowEdge = r + dr < 0 || r + dr >= board.length;
      const colEdge = c + dc < 0 || c + dc >= board.length;
      if (rowEdge || colEdge) {
        // A corner would send the bishop back along the same path.
        if (bounced || (rowEdge && colEdge)) break;
        if (rowEdge) dr = -dr;
        else dc = -dc;
        bounced = true;
      }
      r += dr;
      c += dc;
    }
    return path;
  });
}

export function bishopBankSquares(board: Board, row: number, col: number): Square[] {
  const squares = new Map<number, Square>();
  for (const path of bishopBankPaths(board, row, col)) for (const square of path) {
    squares.set(square[0] * board.length + square[1], square);
  }
  return [...squares.values()];
}

export function pawnAttackSquares(board: Board, row: number, col: number, pawn: Piece): Square[] {
  const direction = pawn.side === 'white' ? -1 : 1;
  const result: Square[] = [];
  const add = (r: number, c: number) => { if (inside(board, r, c)) result.push([r, c]); };
  for (const dc of [-1, 1]) {
    const r = row + direction, c = col + dc;
    add(r, c);
    if (pawn.upgraded && inside(board, r, c) && !board[r][c]) add(r + direction, c + dc);
    if (pawn.ability === 'pawn-backstrike') add(row - direction, c);
  }
  return result;
}

function ordinaryMoves(board: Board, row: number, col: number): Square[] {
  const piece = board[row][col];
  if (!piece || piece.decoy) return [];
  const result: Square[] = [];
  const add = (r: number, c: number) => {
    if (!inside(board, r, c) || board[r][c]?.side === piece.side || board[r][c]?.fortified) return false;
    result.push([r, c]);
    return !board[r][c];
  };
  if (piece.type === 'pawn') {
    const direction = piece.side === 'white' ? -1 : 1;
    const start = pawnStartRow(board.length, piece.side);
    if (inside(board, row + direction, col) && !board[row + direction][col]) {
      result.push([row + direction, col]);
      if ((row === start || piece.upgraded) && inside(board, row + direction * 2, col) && !board[row + direction * 2][col]) result.push([row + direction * 2, col]);
    }
    for (const [r, c] of pawnAttackSquares(board, row, col, piece)) if (board[r][c]) add(r, c);
    for (const dc of [-1, 1]) {
      const r = row + direction, c = col + dc;
      const adjacent = board[row][c];
      if (inside(board, r, c) && !board[r][c] && adjacent?.type === 'pawn' && !adjacent.decoy &&
          adjacent.side !== piece.side && adjacent.enPassantVulnerable && !adjacent.fortified) result.push([r, c]);
    }
  } else if (piece.type === 'knight') {
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) add(row + dr, col + dc);
    if (piece.ability === 'knight-leap') for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) add(row + dr, col + dc);
  } else if (piece.type === 'bishop' && piece.ability === 'bishop-bank') {
    for (const [r, c] of bishopBankSquares(board, row, col)) add(r, c);
  } else {
    const orthogonal = [[-1,0],[1,0],[0,-1],[0,1]];
    const directions = piece.type === 'rook' ? orthogonal : piece.type === 'bishop' ? diagonal : [...orthogonal, ...diagonal];
    for (const [dr, dc] of directions) {
      let jumped = false;
      for (let distance = 1; distance < board.length; distance++) {
        const r = row + dr * distance, c = col + dc * distance;
        if (inside(board, r, c) && board[r][c]?.side === piece.side && piece.ability === 'long-march' && !jumped) {
          jumped = true;
          continue;
        }
        if (!add(r, c) || piece.type === 'king') break;
      }
    }
    if (piece.ability === 'diagonal-shift') for (const [dr, dc] of diagonal) add(row + dr, col + dc);
    if (piece.ability === 'bishop-detour') for (const [dr, dc] of orthogonal) add(row + dr, col + dc);
  }
  return result;
}

type Castle = { rook: Square; kingTo: Square; rookTo: Square };

/**
 * Chess960 castling, which also covers the standard arrangement: the king ends on the
 * original c- or g-file and the rook beside it on the d- or f-file. Castling rights
 * belong only to original pieces, not to their board coordinates.
 */
function castles(board: Board, row: number, col: number): Castle[] {
  const king = board[row][col];
  if (king?.type !== 'king' || king.decoy || !king.castleEligible) return [];
  const border = boardBorder(board.length);
  const result: Castle[] = [];
  for (const direction of [-1, 1]) {
    for (let c = col + direction; inside(board, row, c); c += direction) {
      const rook = board[row][c];
      if (rook?.side !== king.side || rook.type !== 'rook' || rook.decoy || !rook.castleEligible) continue;
      const kingTo: Square = [row, border + (direction > 0 ? 6 : 2)];
      const rookTo: Square = [row, border + (direction > 0 ? 5 : 3)];
      const files = [col, c, kingTo[1], rookTo[1]];
      let clear = true;
      for (let file = Math.min(...files); file <= Math.max(...files); file++) {
        if (file !== col && file !== c && board[row][file]) clear = false;
      }
      if (clear) result.push({ rook: [row, c], kingTo, rookTo });
    }
  }
  return result;
}

/** A castle is requested by moving the king onto its rook, or two or more squares towards it. */
function castleFor(board: Board, from: Square, to: Square): Castle | null {
  return castles(board, ...from).find(castle => (castle.rook[0] === to[0] && castle.rook[1] === to[1]) ||
    (castle.kingTo[0] === to[0] && castle.kingTo[1] === to[1] && Math.abs(to[1] - from[1]) >= 2)) ?? null;
}

function castledBoard(board: Board, from: Square, castle: Castle): Board {
  const next = board.map(rank => rank.slice());
  const king = next[from[0]][from[1]], rook = next[castle.rook[0]][castle.rook[1]];
  next[from[0]][from[1]] = null;
  next[castle.rook[0]][castle.rook[1]] = null;
  next[castle.kingTo[0]][castle.kingTo[1]] = king;
  next[castle.rookTo[0]][castle.rookTo[1]] = rook;
  return next;
}

export function moves(board: Board, row: number, col: number): Square[] {
  const result = ordinaryMoves(board, row, col);
  const add = (square: Square) => {
    if (!result.some(([r, c]) => r === square[0] && c === square[1])) result.push(square);
  };
  for (const castle of castles(board, row, col)) {
    if (Math.abs(castle.kingTo[1] - col) >= 2) add(castle.kingTo);
    add(castle.rook);
  }
  return result;
}

export function visibleSquares(board: Board, side: Side, extra: ReadonlySet<string> = new Set()): Set<string> {
  const visible = new Set(extra);
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    if (board[r][c]?.side !== side || board[r][c]?.decoy) continue;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (inside(board, r + dr, c + dc)) visible.add(`${r + dr},${c + dc}`);
    }
  }
  return visible;
}

export function inCheck(board: Board, side: Side): boolean {
  for (let row = 0; row < board.length; row++) for (let col = 0; col < board.length; col++) {
    if (board[row][col]?.side !== side || board[row][col]?.type !== 'king') continue;
    for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
      const piece = board[r][c];
      if (piece && !piece.decoy && piece.side !== side && ordinaryMoves(board, r, c).some(([mr, mc]) => mr === row && mc === col)) return true;
    }
  }
  return false;
}

function expireEffects(board: Board, movingSide: Side, preview: boolean): boolean {
  let removedBlocker = false;
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const piece = board[r][c];
    if (!piece || piece.side === movingSide || !(piece.fortified || piece.concealed || piece.decoy)) continue;
    if (piece.decoy && piece.decoyTurns === 1) {
      board[r][c] = null;
      removedBlocker = true;
      continue;
    }
    // Previews share pieces with the live board. Only removing blockers changes attacks.
    if (preview) continue;
    delete piece.fortified;
    if (piece.concealed) {
      piece.concealed--;
      if (!piece.concealed) delete piece.concealed;
    }
    if (piece.decoy) piece.decoyTurns = (piece.decoyTurns ?? 2) - 1;
  }
  return removedBlocker;
}

export function finishTurn(board: Board, movingSide: Side): void {
  expireEffects(board, movingSide, false);
}

function safeThroughExpiry(next: Board, side: Side): boolean {
  return !inCheck(next, side) && (!expireEffects(next, side, true) || !inCheck(next, side));
}

function keepsKingSafe(board: Board, from: Square, to: Square): boolean {
  const piece = board[from[0]][from[1]];
  if (!piece || board[to[0]][to[1]]?.type === 'king') return false;
  const castle = castleFor(board, from, to);
  if (castle) {
    if (inCheck(board, piece.side)) return false;
    const direction = Math.sign(castle.kingTo[1] - from[1]);
    for (let c = from[1] + direction; c !== castle.kingTo[1]; c += direction) {
      const transit = board.map(rank => rank.slice());
      transit[from[0]][from[1]] = null;
      transit[castle.rook[0]][castle.rook[1]] = null;
      transit[from[0]][c] = piece;
      if (inCheck(transit, piece.side)) return false;
    }
    return safeThroughExpiry(castledBoard(board, from, castle), piece.side);
  }
  const next = board.map(rank => rank.slice());
  if (piece.type === 'pawn' && from[1] !== to[1] && !next[to[0]][to[1]]) next[from[0]][to[1]] = null;
  next[to[0]][to[1]] = piece;
  next[from[0]][from[1]] = null;
  return safeThroughExpiry(next, piece.side);
}

export type AppliedMove = {
  piece: Piece;
  from: Square;
  to: Square;
  capture: { piece: Piece; square: Square } | null;
  rook: { from: Square; to: Square } | null;
};

/**
 * Apply an already resolved destination in place, or return null without changing
 * the board if it is no longer legal. Call once per completed chess move.
 * For castling, `to` in the result is the king's final square.
 * Promotion and turn counters remain the caller's responsibility.
 */
export function applyResolvedMove(board: Board, from: Square, to: Square): AppliedMove | null {
  if (!inside(board, ...from) || !inside(board, ...to) ||
      !legalMoves(board, ...from).some(([r, c]) => r === to[0] && c === to[1])) return null;
  const piece = board[from[0]][from[1]]!;
  const castle = castleFor(board, from, to);
  const kingTo: Square = castle ? [...castle.kingTo] : [...to];
  const captureSquare: Square = piece.type === 'pawn' && from[1] !== to[1] && !board[to[0]][to[1]]
    ? [from[0], to[1]] : [...to];
  const victim = castle ? null : board[captureSquare[0]][captureSquare[1]];
  const capture = victim ? { piece: victim, square: captureSquare } : null;
  const rook = castle ? { from: [...castle.rook] as Square, to: [...castle.rookTo] as Square } : null;
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const occupant = board[r][c];
    if (occupant?.enPassantVulnerable) {
      const { enPassantVulnerable: _, ...rest } = occupant;
      board[r][c] = rest;
    }
  }
  const moved = { ...piece };
  delete moved.castleEligible;
  delete moved.enPassantVulnerable;
  if (piece.type === 'pawn' && from[1] === to[1] && Math.abs(to[0] - from[0]) === 2) moved.enPassantVulnerable = true;
  board[from[0]][from[1]] = null;
  if (capture) board[captureSquare[0]][captureSquare[1]] = null;
  if (rook) {
    const movedRook = { ...board[rook.from[0]][rook.from[1]]! };
    delete movedRook.castleEligible;
    delete movedRook.ability;
    delete movedRook.concealed;
    board[rook.from[0]][rook.from[1]] = null;
    board[rook.to[0]][rook.to[1]] = movedRook;
  }
  board[kingTo[0]][kingTo[1]] = moved;
  return { piece: moved, from: [...from], to: kingTo, capture, rook };
}

export function legalMoves(board: Board, row: number, col: number): Square[] {
  return moves(board, row, col).filter(to => keepsKingSafe(board, [row, col], to));
}

export function hasLegalMove(board: Board, side: Side): boolean {
  return board.some((rank, r) => rank.some((piece, c) => piece?.side === side && legalMoves(board, r, c).length > 0));
}

export function distinctMoves(board: Board, from: Square): MoveInput[] {
  return legalMoves(board, ...from).flatMap((to): MoveInput[] => {
    const castle = castleFor(board, from, to);
    if (castle && to[1] !== castle.rook[1]) return [];
    return completesPromotion(board, from, to) ? promotions.map(promotion => ({ from, to, promotion })) : [{ from, to }];
  });
}

export class PromotionRequired extends Error {
  constructor() { super('Choose a queen, rook, bishop or knight to promote.'); }
}

export function completesPromotion(board: Board, from: Square, to: Square): boolean {
  const piece = board[from[0]][from[1]];
  return piece?.type === 'pawn' && to[0] === (piece.side === 'white' ? 0 : board.length - 1);
}

export function completeMove(board: Board, { from, to, promotion }: MoveInput): AppliedMove {
  const promotes = completesPromotion(board, from, to);
  if (promotes && promotion === undefined) {
    if (!legalMoves(board, ...from).some(([r, c]) => r === to[0] && c === to[1])) throw new Error('Move is no longer legal.');
    throw new PromotionRequired();
  }
  if (promotion !== undefined && (!promotes || !isPromotion(promotion))) throw new Error('Invalid promotion.');
  const result = applyResolvedMove(board, from, to);
  if (!result) throw new Error('Move is no longer legal.');
  delete result.piece.ability;
  delete result.piece.concealed;
  if (promotion) {
    const promoted = { ...result.piece, type: promotion };
    delete promoted.enPassantVulnerable;
    delete promoted.upgraded;
    board[to[0]][to[1]] = promoted;
  }
  finishTurn(board, result.piece.side);
  return result;
}

function moveAttempts(board: Board, row: number, col: number, extra: ReadonlySet<string>) {
  const piece = board[row][col];
  if (!piece) return [];
  const from: Square = [row, col];
  const visible = visibleSquares(board, piece.side, extra);
  const knownBoard = board.map((rank, r) => rank.map((occupant, c) =>
    occupant?.side === piece.side || (visible.has(`${r},${c}`) && (!occupant?.concealed || extra.has(`${r},${c}`))) ? occupant : null));
  const candidates = moves(knownBoard, row, col);
  const actual = moves(board, row, col);
  if (piece.type === 'pawn' && !piece.decoy) {
    for (const to of actual) {
      // Captures through smoke, en passant and longer captures can be absent from the visible board.
      if (to[1] !== col && !candidates.some(([r, c]) => r === to[0] && c === to[1])) candidates.push(to);
    }
  }
  return candidates.flatMap(requested => {
    const destination = resolveAttempt(board, knownBoard, from, requested, actual);
    return destination !== null && keepsKingSafe(board, from, destination) ? [{ requested, destination }] : [];
  });
}

export function moveOptions(board: Board, row: number, col: number, extra: ReadonlySet<string> = new Set()): Square[] {
  return moveAttempts(board, row, col, extra).map(({ requested }) => requested);
}

export function resolveMove(board: Board, from: Square, requested: Square, extra: ReadonlySet<string> = new Set()): Square | null {
  return moveAttempts(board, ...from, extra).find(({ requested: [r, c] }) => r === requested[0] && c === requested[1])?.destination ?? null;
}

function resolveAttempt(board: Board, knownBoard: Board, from: Square, requested: Square, legal: Square[]): Square | null {
  const [row, col] = from;
  const [targetRow, targetCol] = requested;
  if (legal.some(([r, c]) => r === targetRow && c === targetCol)) return requested;

  const piece = board[row][col]!;
  if (piece.type === 'bishop' && piece.ability === 'bishop-bank') {
    // An attempt can only follow a path that appeared open in the preview.
    for (const path of bishopBankPaths(knownBoard, row, col)) {
      const end = path.findIndex(([r, c]) => r === targetRow && c === targetCol);
      if (end < 0) continue;
      let destination: Square | null = null;
      for (let i = 0; i <= end; i++) {
        const [r, c] = path[i];
        const occupant = board[r][c];
        if (occupant?.side === piece.side || occupant?.fortified) break;
        destination = path[i];
        if (occupant) break;
      }
      if (destination) return destination;
    }
    return null;
  }
  const sliding = piece.type === 'rook' || piece.type === 'bishop' || piece.type === 'queen';
  if (!sliding && !(piece.type === 'pawn' && col === targetCol)) return null;
  const dr = Math.sign(targetRow - row), dc = Math.sign(targetCol - col);
  const distance = Math.max(Math.abs(targetRow - row), Math.abs(targetCol - col));
  let destination: Square | null = null;
  let jumped = false;
  for (let step = 1; step <= distance; step++) {
    const r = row + dr * step, c = col + dc * step;
    if (piece.ability === 'long-march' && !jumped && board[r][c]?.side === piece.side) {
      jumped = true;
      continue;
    }
    if (!legal.some(([mr, mc]) => mr === r && mc === c)) break;
    destination = [r, c];
    if (board[r][c]) break;
  }
  return destination;
}

function captureTargets(board: Board, row: number, col: number): Square[] {
  const piece = board[row][col]!;
  return ordinaryMoves(board, row, col).flatMap(([r, c]): Square[] => {
    if (board[r][c]) return [[r, c]];
    const adjacent = board[row][c];
    if (piece.type === 'pawn' && c !== col && adjacent?.type === 'pawn' &&
        adjacent.side !== piece.side && adjacent.enPassantVulnerable) return [[row, c]];
    return [];
  });
}

export function hiddenThreats(board: Board, side: Side, extra: ReadonlySet<string> = new Set()): Set<string> {
  const visible = visibleSquares(board, side, extra);
  const threatened = new Set<string>();
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const piece = board[r][c];
    if (!piece || piece.decoy || piece.side === side || (visible.has(`${r},${c}`) && (!piece.concealed || extra.has(`${r},${c}`)))) continue;
    for (const [row, col] of captureTargets(board, r, c)) {
      if (board[row][col]?.side === side) threatened.add(`${row},${col}`);
    }
  }
  return threatened;
}

export function hiddenAttackTargets(board: Board, side: Side, extra: ReadonlySet<string> = new Set()): Set<string> {
  const visible = visibleSquares(board, side, extra);
  const targets = new Set<string>();
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    if (board[r][c]?.side !== side || board[r][c]?.decoy) continue;
    for (const [row, col] of captureTargets(board, r, c)) {
      const target = board[row][col];
      if (target && target.side !== side && (!visible.has(`${row},${col}`) || (target.concealed && !extra.has(`${row},${col}`)))) targets.add(`${row},${col}`);
    }
  }
  return targets;
}

export function hiddenAttacks(board: Board, side: Side, extra: ReadonlySet<string> = new Set()): Set<string> {
  const visible = visibleSquares(board, side, extra);
  const attacking = new Set<string>();
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    if (board[r][c]?.side !== side || board[r][c]?.decoy) continue;
    if (captureTargets(board, r, c).some(([row, col]) => {
      const target = board[row][col];
      return target !== null && target.side !== side && (!visible.has(`${row},${col}`) || (!!target.concealed && !extra.has(`${row},${col}`)));
    })) attacking.add(`${r},${c}`);
  }
  return attacking;
}
