import { hiddenAttacks, hiddenThreats, visibleSquares, type Board, type Piece, type PieceType } from './game';
import { sprite } from './piece-art';
import { renderPowerCard } from './power-card';
import { powers, squareFile, squareRank } from './powerups';

// A mid-game Italian position seen from White's side with fog of war. White just played Nb1–c3.
const position = ['r.bq.rk.', 'ppp..ppp', '..np.n..', '..b.p...', '..B.P...', '..NP.N..', 'PPP..PPP', 'R.BQ.RK.'];
const letters: Record<string, PieceType> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const lastMove = { from: '7,1', to: '5,2' };
const fortified = '4,2';

function showcaseBoard(): Board {
  return position.map((rank, r) => [...rank].map((letter, c): Piece | null => letter === '.' ? null : {
    side: letter === letter.toUpperCase() ? 'white' : 'black',
    type: letters[letter.toLowerCase()],
    ...(`${r},${c}` === fortified ? { fortified: true } : {}),
  }));
}

function renderBoard(frame: HTMLElement) {
  const board = showcaseBoard();
  const size = board.length;
  const visible = visibleSquares(board, 'white');
  const threatened = hiddenThreats(board, 'white');
  const attacking = hiddenAttacks(board, 'white');
  const axis = Array.from({ length: size }, (_, index) => index);
  for (const ranks of frame.querySelectorAll('.board-ranks')) {
    ranks.replaceChildren(...axis.map(r => Object.assign(document.createElement('span'), { textContent: String(squareRank(size, r)) })));
  }
  for (const files of frame.querySelectorAll('.board-files')) {
    files.replaceChildren(...axis.map(c => Object.assign(document.createElement('span'), { textContent: squareFile(size, c) })));
  }
  const rows = board.map((rank, r) => {
    const row = document.createElement('div');
    row.className = 'board-row';
    row.append(...rank.map((piece, c) => {
      const key = `${r},${c}`;
      const hidden = !visible.has(key);
      const square = document.createElement('div');
      square.className = `square ${(r + c) % 2 ? 'square-dark' : 'square-light'}`;
      square.classList.toggle('fogged', hidden);
      square.classList.toggle('last-move', key === lastMove.from || key === lastMove.to);
      square.classList.toggle('threatened', threatened.has(key));
      if (hidden) {
        square.style.setProperty('--fog-x', `${c / (size - 1) * 100}%`);
        square.style.setProperty('--fog-y', `${r / (size - 1) * 100}%`);
      }
      if (piece && !(hidden && piece.side === 'black')) {
        square.innerHTML = sprite(piece);
        if (key === lastMove.to) square.querySelector('.piece')?.classList.add('showcase-arrival');
      }
      if (threatened.has(key)) square.insertAdjacentHTML('beforeend', '<span class="threat-marker">!</span>');
      if (attacking.has(key)) square.insertAdjacentHTML('beforeend', '<span class="attack-marker">+</span>');
      if (piece?.fortified) square.insertAdjacentHTML('beforeend', '<span class="piece-badges"><span>F</span></span>');
      return square;
    }));
    return row;
  });
  frame.querySelector('.board')?.replaceChildren(...rows);
}

function renderCarousel(carousel: HTMLElement) {
  const track = carousel.querySelector<HTMLElement>('.carousel-track');
  const previous = carousel.querySelector<HTMLButtonElement>('[data-step="-1"]');
  const next = carousel.querySelector<HTMLButtonElement>('[data-step="1"]');
  if (!track || !previous || !next) return;
  track.replaceChildren(...powers.map(power => {
    const card = document.createElement('li');
    renderPowerCard(card, power.id);
    return card;
  }));
  const update = () => {
    const end = track.scrollWidth - track.clientWidth;
    previous.disabled = track.scrollLeft <= 1;
    next.disabled = track.scrollLeft >= end - 1;
  };
  for (const button of [previous, next]) {
    button.addEventListener('click', () => {
      const card = track.firstElementChild as HTMLElement | null;
      const gap = parseFloat(getComputedStyle(track).columnGap) || 0;
      const step = card ? card.offsetWidth + gap : track.clientWidth;
      const perView = Math.max(1, Math.floor((track.clientWidth + gap) / step));
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      track.scrollBy({ left: Number(button.dataset.step) * step * perView, behavior: reduce ? 'auto' : 'smooth' });
    });
  }
  track.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(track);
  update();
}

let rendered = false;

export function renderShowcase(root: ParentNode = document) {
  if (rendered) return;
  rendered = true;
  const frame = root.querySelector<HTMLElement>('#showcase-frame');
  const carousel = root.querySelector<HTMLElement>('#power-carousel');
  if (frame) renderBoard(frame);
  if (carousel) renderCarousel(carousel);
}
