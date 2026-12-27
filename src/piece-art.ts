import type { Piece, PieceType } from './game';

const sprites: Record<PieceType, { body: string; highlight: string; detail: string }> = {
  pawn: {
    body: 'M10 4h4v1h2v4h-2v2h-1v3h2v2h2v2H7v-2h2v-2h2v-3h-1V9H8V5h2z',
    highlight: 'M10 5h4v1h-4zM9 6h1v2H9zM10 15h2v2h-2z',
    detail: 'M10 10h4v1h-4zM14 6h1v3h-1z',
  },
  rook: {
    body: 'M5 3h3v3h2V3h4v3h2V3h3v6h-2v2h-1v7H8v-7H7V9H5z',
    highlight: 'M6 4h1v3H6zM11 4h2v3h-2zM17 4h1v3h-1zM9 11h2v6H9z',
    detail: 'M6 8h12v1H6zM8 10h8v1H8zM14 12h1v4h-1z',
  },
  knight: {
    body: 'M10 4V2h3v2h3v1h2v2h1v11H8v-2h1v-2h2v-3H9v1H5v-1H3V8h2V6h2V4z',
    highlight: 'M11 3h1v2h-1zM7 5h3v1H7zM5 7h2v1H5zM12 13h2v4h-2z',
    detail: 'M8 7h2v2H8zM4 10h3v1H4zM14 5h2v2h2v3h1v8h-3v-8h-1V7h-1z',
  },
  bishop: {
    body: 'M11 2h2v2h2v2h2v4h-2v2h-2v2h2v2h2v2H7v-2h2v-2h2v-2H9v-2H7V6h2V4h2z',
    highlight: 'M11 4h1v2h-1zM9 6h1v3H9zM10 15h2v2h-2z',
    detail: 'M13 5h2v2h-2v2h-2V7h2zM10 12h4v1h-4z',
  },
  queen: {
    body: 'M4 4h3v4h2V3h2v5h2V3h2v5h2V4h3v5h-1v2h-1v2h-3v5H9v-5H6v-2H5V9H4z',
    highlight: 'M5 5h1v3H5zM10 4h1v4h-1zM14 4h1v4h-1zM10 14h2v3h-2z',
    detail: 'M7 11h10v2H7zM17 8h2v2h-2z',
  },
  king: {
    body: 'M11 2h2v2h2v2h-2v2h4v3h-1v2h-1v5H9v-5H8v-2H7V8h4V6H9V4h2z',
    highlight: 'M11 3h1v2h-1zM8 9h3v1H8zM10 14h2v3h-2z',
    detail: 'M9 11h6v2H9zM15 9h1v2h-1z',
  },
};

export function sprite(piece: Piece): string {
  const { body, highlight, detail } = sprites[piece.type];
  const fill = piece.side === 'white' ? '#fff3da' : '#40364a';
  const light = piece.side === 'white' ? '#fffdf3' : '#8e7d98';
  const shadow = piece.side === 'white' ? '#795548' : '#1c1626';
  return `<svg class="piece ${piece.side}" viewBox="0 0 24 24" aria-hidden="true" shape-rendering="crispEdges">
    <path d="${body}" fill="${fill}" stroke="${shadow}" stroke-width="1.25" stroke-linejoin="miter"/>
    <path d="${highlight}" fill="${light}"/>
    <path d="${detail}" fill="${shadow}"/>
    <path d="M6 18h12v2h2v2H4v-2h2z" fill="${fill}" stroke="${shadow}" stroke-width="1.25" stroke-linejoin="miter"/>
    <path d="M7 19h10v1H7zM5 21h14v1H5z" fill="${light}"/>
  </svg>`;
}
