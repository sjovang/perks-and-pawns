import type { Board, PieceType } from './game';

const material: Record<PieceType, number> = {
  pawn: 10, knight: 30, bishop: 30, rook: 50, queen: 90, king: 0,
};

export function estimateInitiative({ board, fogOfWar }: { board: Board; fogOfWar: boolean }): number | null {
  if (fogOfWar) return null;

  const middle = board.length - 1;
  let balance = 0;
  for (const [row, rank] of board.entries()) {
    for (const [col, piece] of rank.entries()) {
      if (!piece) continue;
      // Use only the side and type both seats see, even for a private Decoy.
      const { side, type } = piece;
      const distance = Math.max(Math.abs(2 * row - middle), Math.abs(2 * col - middle));
      const centerBonus = type === 'pawn' || type === 'knight' || type === 'bishop'
        ? distance <= 1 ? 2 : distance <= 3 ? 1 : 0
        : 0;
      balance += (side === 'black' ? 1 : -1) * (material[type] + centerBonus);
    }
  }
  return Math.max(-50, Math.min(50, balance)) / 10;
}
