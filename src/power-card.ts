import { powerDetails, type PowerId } from './powerups';

const svgNamespace = 'http://www.w3.org/2000/svg';

export function renderPowerCard(card: HTMLElement, id: PowerId, power = powerDetails(id)) {
  card.classList.add('power-card');
  const art = document.createElementNS(svgNamespace, 'svg');
  art.classList.add('power-card-art');
  art.setAttribute('aria-hidden', 'true');
  const illustration = document.createElementNS(svgNamespace, 'use');
  illustration.setAttribute('href', `/power-art.svg#${'art' in power ? power.art : id}`);
  art.append(illustration);
  const heading = document.createElement('span');
  heading.className = 'power-card-heading';
  const title = document.createElement('strong');
  title.textContent = power.name;
  heading.append(title);
  const description = document.createElement('span');
  description.textContent = power.description;
  card.append(art, heading, description);
  return { heading, description };
}

// A pixel chessboard in a warm frame, with a gem at its center. Each checker square is 2 × 2 units.
const backChecker = Array.from({ length: 24 }, (_, index) => [1 + (index % 4) * 2, 1 + Math.floor(index / 4) * 2])
  .filter(([x, y]) => ((x + y) / 2) % 2 === 1)
  .map(([x, y]) => `M${x} ${y}h2v2h-2z`).join('');

/** The face-down side of a perk card: what a player sees of the opponent's hand. */
export function cardBack(): SVGSVGElement {
  const back = document.createElementNS(svgNamespace, 'svg');
  back.classList.add('card-back');
  back.setAttribute('viewBox', '0 0 10 14');
  back.setAttribute('shape-rendering', 'crispEdges');
  back.setAttribute('aria-hidden', 'true');
  for (const [fill, d] of [
    ['#eab48e', 'M0 0h10v14H0z'],
    ['#3d3039', 'M1 1h8v12H1z'],
    ['#6a5a86', backChecker],
    ['#ffcfad', 'M4 6h2v2H4z'],
  ]) {
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('fill', fill);
    path.setAttribute('d', d);
    back.append(path);
  }
  return back;
}
