export type Side = 'white' | 'black';
export type PieceType = 'pawn' | 'rook' | 'knight' | 'bishop' | 'queen' | 'king';
export type Piece = {
  side: Side;
  type: PieceType;
  upgraded?: boolean;
  ability?: 'knight-leap' | 'long-march' | 'diagonal-shift' | 'bishop-detour';
  fortified?: boolean;
  decoy?: boolean;
  decoyTurns?: number;
  concealed?: number;
  castleEligible?: boolean;
  enPassantVulnerable?: boolean;
};
export type Board = (Piece | null)[][];
export type Square = [number, number];

export const INITIAL_BOARD_SIZE = 8;

const backRank: PieceType[] = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
const inside = (board: Board, r: number, c: number) => r >= 0 && r < board.length && c >= 0 && c < board.length;

export function boardBorder(boardSize: number): number {
  return (boardSize - INITIAL_BOARD_SIZE) / 2;
}

export function pawnStartRow(boardSize: number, side: Side): number {
  const offset = boardBorder(boardSize) + 1;
  return side === 'white' ? boardSize - 1 - offset : offset;
}

export function initialBoard(): Board {
  const board: Board = Array.from({ length: INITIAL_BOARD_SIZE }, () => Array(INITIAL_BOARD_SIZE).fill(null));
  for (let c = 0; c < INITIAL_BOARD_SIZE; c++) {
    board[0][c] = { side: 'black', type: backRank[c], ...(backRank[c] === 'king' || backRank[c] === 'rook' ? { castleEligible: true } : {}) };
    board[1][c] = { side: 'black', type: 'pawn' };
    board[6][c] = { side: 'white', type: 'pawn' };
    board[7][c] = { side: 'white', type: backRank[c], ...(backRank[c] === 'king' || backRank[c] === 'rook' ? { castleEligible: true } : {}) };
  }
  return board;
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
    for (const dc of [-1, 1]) {
      const r = row + direction, c = col + dc;
      if (inside(board, r, c) && board[r][c] && board[r][c]?.side !== piece.side && !board[r][c]?.fortified) result.push([r, c]);
      const adjacent = board[row][c];
      if (inside(board, r, c) && !board[r][c] && adjacent?.type === 'pawn' && !adjacent.decoy &&
          adjacent.side !== piece.side && adjacent.enPassantVulnerable && !adjacent.fortified) result.push([r, c]);
      const r2 = row + direction * 2, c2 = col + dc * 2;
      if (piece.upgraded && inside(board, r2, c2) && !board[r][c] && board[r2][c2] && board[r2][c2]?.side !== piece.side && !board[r2][c2]?.fortified) result.push([r2, c2]);
    }
  } else if (piece.type === 'knight') {
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) add(row + dr, col + dc);
    if (piece.ability === 'knight-leap') for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) add(row + dr, col + dc);
  } else {
    const orthogonal = [[-1,0],[1,0],[0,-1],[0,1]];
    const diagonal = [[-1,-1],[-1,1],[1,-1],[1,1]];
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

// Castling rights belong only to original pieces, not to their board coordinates.
function castleRook(board: Board, from: Square, to: Square): Square | null {
  const [row, col] = from;
  const king = board[row][col];
  if (king?.type !== 'king' || king.decoy || !king.castleEligible || to[0] !== row || Math.abs(to[1] - col) !== 2) return null;
  const direction = Math.sign(to[1] - col);
  for (let c = col + direction; inside(board, row, c); c += direction) {
    const occupant = board[row][c];
    if (!occupant) continue;
    return Math.abs(c - col) >= 3 && occupant.side === king.side && occupant.type === 'rook' &&
      !occupant.decoy && occupant.castleEligible ? [row, c] : null;
  }
  return null;
}

export function moves(board: Board, row: number, col: number): Square[] {
  const result = ordinaryMoves(board, row, col);
  for (const dc of [-2, 2]) {
    const to: Square = [row, col + dc];
    if (castleRook(board, [row, col], to)) result.push(to);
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

function keepsKingSafe(board: Board, from: Square, to: Square): boolean {
  const piece = board[from[0]][from[1]];
  if (!piece || board[to[0]][to[1]]?.type === 'king') return false;
  const rookFrom = castleRook(board, from, to);
  if (rookFrom) {
    if (inCheck(board, piece.side)) return false;
    const transit = board.map(rank => rank.slice());
    transit[from[0]][from[1] + Math.sign(to[1] - from[1])] = piece;
    transit[from[0]][from[1]] = null;
    if (inCheck(transit, piece.side)) return false;
  }
  const next = board.map(rank => rank.slice());
  if (piece.type === 'pawn' && from[1] !== to[1] && !next[to[0]][to[1]]) next[from[0]][to[1]] = null;
  if (rookFrom) {
    next[from[0]][from[1] + Math.sign(to[1] - from[1])] = next[rookFrom[0]][rookFrom[1]];
    next[rookFrom[0]][rookFrom[1]] = null;
  }
  next[to[0]][to[1]] = piece;
  next[from[0]][from[1]] = null;
  return !inCheck(next, piece.side);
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
 * Promotion and turn counters remain the caller's responsibility.
 */
export function applyResolvedMove(board: Board, from: Square, to: Square): AppliedMove | null {
  if (!inside(board, ...from) || !inside(board, ...to) ||
      !legalMoves(board, ...from).some(([r, c]) => r === to[0] && c === to[1])) return null;
  const piece = board[from[0]][from[1]]!;
  const rookFrom = castleRook(board, from, to);
  const captureSquare: Square = piece.type === 'pawn' && from[1] !== to[1] && !board[to[0]][to[1]]
    ? [from[0], to[1]] : [...to];
  const victim = board[captureSquare[0]][captureSquare[1]];
  const capture = victim ? { piece: victim, square: captureSquare } : null;
  const rook = rookFrom ? { from: rookFrom, to: [from[0], from[1] + Math.sign(to[1] - from[1])] as Square } : null;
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
  board[to[0]][to[1]] = moved;
  return { piece: moved, from: [...from], to: [...to], capture, rook };
}

export function legalMoves(board: Board, row: number, col: number): Square[] {
  return moves(board, row, col).filter(to => keepsKingSafe(board, [row, col], to));
}

export function moveOptions(board: Board, row: number, col: number, extra: ReadonlySet<string> = new Set()): Square[] {
  const piece = board[row][col];
  if (!piece) return [];
  const visible = visibleSquares(board, piece.side, extra);
  const knownBoard = board.map((rank, r) => rank.map((occupant, c) =>
    occupant?.side === piece.side || (visible.has(`${r},${c}`) && (!occupant?.concealed || extra.has(`${r},${c}`))) ? occupant : null));
  const candidates = moves(knownBoard, row, col);
  if (piece.type === 'pawn' && !piece.decoy) {
    for (const to of ordinaryMoves(board, row, col)) {
      const adjacent = board[row][to[1]];
      if (Math.abs(to[1] - col) === 1 && !board[to[0]][to[1]] && adjacent?.side !== piece.side &&
          adjacent?.enPassantVulnerable && !candidates.some(([r, c]) => r === to[0] && c === to[1])) candidates.push(to);
    }
  }
  if (piece.type === 'pawn' && piece.upgraded && !piece.decoy) {
    for (const to of ordinaryMoves(board, row, col)) {
      if (Math.abs(to[0] - row) === 2 && Math.abs(to[1] - col) === 2 &&
          !candidates.some(([r, c]) => r === to[0] && c === to[1])) candidates.push(to);
    }
  }
  return candidates.filter(requested => {
    const destination = resolveAttempt(board, [row, col], requested);
    return destination !== null && keepsKingSafe(board, [row, col], destination);
  });
}

export function resolveMove(board: Board, from: Square, requested: Square, extra: ReadonlySet<string> = new Set()): Square | null {
  if (!moveOptions(board, ...from, extra).some(([r, c]) => r === requested[0] && c === requested[1])) return null;
  return resolveAttempt(board, from, requested);
}

function resolveAttempt(board: Board, from: Square, requested: Square): Square | null {
  const [row, col] = from;
  const [targetRow, targetCol] = requested;
  const legal = moves(board, row, col);
  if (legal.some(([r, c]) => r === targetRow && c === targetCol)) return requested;

  const piece = board[row][col]!;
  const sliding = piece.type === 'rook' || piece.type === 'bishop' || piece.type === 'queen';
  if (!sliding && !(piece.type === 'pawn' && col === targetCol)) return null;
  const dr = Math.sign(targetRow - row), dc = Math.sign(targetCol - col);
  const distance = Math.max(Math.abs(targetRow - row), Math.abs(targetCol - col));
  let destination: Square | null = null;
  for (let step = 1; step <= distance; step++) {
    const r = row + dr * step, c = col + dc * step;
    if (!legal.some(([mr, mc]) => mr === r && mc === c)) break;
    destination = [r, c];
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
