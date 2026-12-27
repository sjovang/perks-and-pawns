import { expect, test } from 'vitest';
import { applyResolvedMove, initialBoard, legalMoves, type Board, type PieceType, type Side } from '../src/game';

// https://www.chessprogramming.org/Perft_Results — these depths never reach promotion.
function perft(board: Board, side: Side, depth: number): number {
  let nodes = 0;
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const piece = board[r][c];
    if (piece?.side !== side) continue;
    // Standard perft counts castling by the king's destination, not also by the king-on-rook input.
    const destinations = legalMoves(board, r, c).filter(([row, col]) => {
      const target = board[row][col];
      return !(piece.type === 'king' && target?.side === side && target.type === 'rook');
    });
    if (depth === 1) {
      nodes += destinations.length;
      continue;
    }
    for (const to of destinations) {
      const child = board.map(rank => rank.slice());
      if (!applyResolvedMove(child, [r, c], to)) throw new Error(`Rejected legal move ${r},${c} to ${to}`);
      nodes += perft(child, side === 'white' ? 'black' : 'white', depth - 1);
    }
  }
  return nodes;
}

function position(ranks: string[], castling: boolean): Board {
  const types: Record<string, PieceType> = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
  return ranks.map(rank => [...rank].map(symbol => {
    if (symbol === '.') return null;
    const type = types[symbol.toLowerCase()];
    if (!type) throw new Error(`Unknown piece: ${symbol}`);
    return {
      side: symbol === symbol.toUpperCase() ? 'white' : 'black',
      type,
      ...(castling && (type === 'king' || type === 'rook') ? { castleEligible: true } : {}),
    };
  }));
}

test.each([
  { name: 'initial position', board: initialBoard(), counts: [20, 400, 8902] },
  {
    name: 'Kiwipete (all castling rights)',
    board: position([
      'r...k..r', 'p.ppqpb.', 'bn..pnp.', '...PN...',
      '.p..P...', '..N..Q.p', 'PPPBBPPP', 'R...K..R',
    ], true),
    counts: [48, 2039],
  },
  {
    name: 'position 3 (en passant at depth 3)',
    board: position([
      '........', '..p.....', '...p....', 'KP.....r',
      '.R...p.k', '........', '....P.P.', '........',
    ], false),
    counts: [14, 191, 2812],
  },
])('legal move counts from $name', ({ board, counts }) => {
  counts.forEach((count, index) => expect(perft(board, 'white', index + 1), `depth ${index + 1}`).toBe(count));
});
