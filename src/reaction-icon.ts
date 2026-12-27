import type { ReactionEmoji } from './reactions';

const face = 'M5 1h6v1h2v1h1v2h1v6h-1v2h-1v1h-2v1H5v-1H3v-1H2v-2H1V5h1V3h1V2h2z';
const faceShade = 'M14 5h1v6h-1v2h-1v1h-2v1H5v-1h6v-1h2v-2h1z';
const faceLight = 'M5 2h5v1H5zM3 4h2v1H4v2H3z';

const sprites: Record<ReactionEmoji, { body: string; shade: string; light: string; detail: string }> = {
  '👍': {
    body: 'M7 1h3v1h1v3h-1v1h4v1h1v3h-1v3h-1v2H6v-1H1V7h5V6h1z',
    shade: 'M1 7h4v7H1zM14 8h1v2h-1v3h-1v2H6v-2h6v-2h1V9h1z',
    light: 'M8 2h2v1H8zM7 7h6v1H7zM2 8h2v1H2z',
    detail: 'M5 8h1v5H5zM2 11h2v2H2z',
  },
  '👏': {
    body: 'M5 4h2V3h2v1h1v1h2v1h1v1h1v2h1v3h-1v2h-2v1H8v-1H6v-1H5v-1H4v-1H3V8H2V7h2V6h1z',
    shade: 'M8 4h1v1h2v1h2v1h1v2h1v3h-1v2h-2v1H8v-1h3v-1h1v-2h1V9h-1V8h-1V7h-1V6H9V5H8z',
    light: 'M5 5h1v1H5zM4 8h1v2H4zM4 1h1v2H4zM1 3h2v1H1zM12 1h1v2h-1zM14 3h2v1h-2z',
    detail: 'M7 5h1v1h1v1h1v1h1v1h-1V8H9V7H8V6H7zM5 7h1v1h1v1h1v1H7V9H6V8H5z',
  },
  '😮': {
    body: face, shade: faceShade, light: faceLight,
    detail: 'M4 6h2v2H4zM10 6h2v2h-2zM7 9h2v1h1v2H9v1H7v-1H6v-2h1z',
  },
  '😄': {
    body: face, shade: faceShade,
    light: `${faceLight}M6 10h4v1H6z`,
    detail: 'M5 5h1v1h1v1H6V6H5v1H4V6h1zM10 5h1v1h1v1h-1V6h-1v1H9V6h1zM4 9h8v2h-1v1h-1v1H6v-1H5v-1H4z',
  },
  '🤔': {
    body: face, shade: `${faceShade}M13 10h1v2h-1v2h-2v1H8v-2H7v-1h2v1h2v-2h2z`, light: faceLight,
    detail: 'M4 7h3v1H4zM9 4h3v1H9zM10 6h2v2h-2zM5 10h3v1H5zM9 12h2v1H9z',
  },
};

export function reactionIcon(emoji: ReactionEmoji): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  icon.setAttribute('viewBox', '0 0 16 16');
  icon.setAttribute('shape-rendering', 'crispEdges');
  icon.setAttribute('aria-hidden', 'true');
  icon.classList.add('reaction-icon');
  const { body, shade, light, detail } = sprites[emoji];
  for (const [path, fill] of [
    [body, 'var(--accent)'], [shade, 'var(--board-frame)'],
    [detail, 'var(--board-marker-ink)'], [light, 'var(--pale-ink)'],
  ]) {
    const layer = document.createElementNS(namespace, 'path');
    layer.setAttribute('d', path);
    layer.setAttribute('fill', fill);
    icon.append(layer);
  }
  return icon;
}
