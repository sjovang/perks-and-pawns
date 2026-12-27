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
