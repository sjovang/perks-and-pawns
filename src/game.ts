export type Side = 'white' | 'black';
export type PieceType = 'pawn' | 'rook' | 'knight' | 'bishop' | 'queen' | 'king';
export type Piece = { side: Side; type: PieceType };
export type Board = (Piece | null)[][];
export type Square = [number, number];

const backRank: PieceType[] = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
const inside = (r: number, c: number) => r >= 0 && r < 8 && c >= 0 && c < 8;

export function initialBoard(): Board {
  const board: Board = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (let c = 0; c < 8; c++) {
    board[0][c] = { side: 'black', type: backRank[c] };
    board[1][c] = { side: 'black', type: 'pawn' };
    board[6][c] = { side: 'white', type: 'pawn' };
    board[7][c] = { side: 'white', type: backRank[c] };
  }
  return board;
}

export function moves(board: Board, row: number, col: number): Square[] {
  const piece = board[row][col];
  if (!piece) return [];
  const result: Square[] = [];
  const add = (r: number, c: number) => {
    if (!inside(r, c) || board[r][c]?.side === piece.side) return false;
    result.push([r, c]);
    return !board[r][c];
  };
  if (piece.type === 'pawn') {
    const direction = piece.side === 'white' ? -1 : 1;
    const start = piece.side === 'white' ? 6 : 1;
    if (inside(row + direction, col) && !board[row + direction][col]) {
      result.push([row + direction, col]);
      if (row === start && !board[row + direction * 2][col]) result.push([row + direction * 2, col]);
    }
    for (const dc of [-1, 1]) {
      const r = row + direction, c = col + dc;
      if (inside(r, c) && board[r][c] && board[r][c]?.side !== piece.side) result.push([r, c]);
    }
  } else if (piece.type === 'knight') {
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) add(row + dr, col + dc);
  } else {
    const orthogonal = [[-1,0],[1,0],[0,-1],[0,1]];
    const diagonal = [[-1,-1],[-1,1],[1,-1],[1,1]];
    const directions = piece.type === 'rook' ? orthogonal : piece.type === 'bishop' ? diagonal : [...orthogonal, ...diagonal];
    for (const [dr, dc] of directions) {
      for (let distance = 1; distance < 8; distance++) {
        if (!add(row + dr * distance, col + dc * distance) || piece.type === 'king') break;
      }
    }
  }
  return result;
}

export function visibleSquares(board: Board, side: Side): Set<string> {
  const visible = new Set<string>();
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    if (board[r][c]?.side !== side) continue;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (inside(r + dr, c + dc)) visible.add(`${r + dr},${c + dc}`);
    }
  }
  return visible;
}
