import '../styles.css';
import { type Board, type Piece, type PieceType, type Side, type Square } from './game';
import { powers, squareName, type PowerId } from './powerups';
import type { MatchAction, MatchView } from './online-match';

function element<T extends Element>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

const boardElement = element<HTMLDivElement>('#board');
const dialog = element<HTMLDialogElement>('#info-dialog');
const powerDialog = element<HTMLDialogElement>('#power-dialog');
const powerCards = element<HTMLDivElement>('#power-cards');
const targetPrompt = element<HTMLElement>('#power-target-prompt');
const setupPanel = element<HTMLDivElement>('#game-setup');
let board: Board;
let turn: Side;
let selected: Square | null;
let possibleMoves: Square[];
let lastMove: Square[];
let gameOver: boolean;
let moveNotice: string;
let banned: PowerId[];
let draft: PowerId[];
let offered: PowerId[];
let pendingPower: PowerId | null;
let targetChoices: { square: Square; value: string }[];
let targetHints: Set<string>;
let phase: 'setup' | 'ban' | 'choice' | 'target' | 'playing';
let interval = 6;
type RemoteView = MatchView & { joined: boolean; online: boolean };
let remote: RemoteView | null = null;
let roomId = new URLSearchParams(location.search).get('game');
let secret = roomId ? localStorage.getItem(`night-gambit:${roomId}`) : null;
let sending = false;
let polling: number | undefined;
let requestGeneration = 0;
let movingAnimation: Animation | null = null;
let moveVersion = 0;
let isMoving = false;
let drag: {
  pointerId: number;
  startX: number;
  startY: number;
  source: SVGElement;
  preview: SVGElement;
  moved: boolean;
} | null = null;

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

type DialogContent = [string, string, string, string];
const powerInfo: Record<string, DialogContent> = {
  help: ['FIELD MANUAL / 01', '✳', 'INTO THE FOG', 'Invite a friend with your game link. Click or drag a movable piece to a highlighted square. Use Space and the arrow keys to play with a keyboard. You cannot leave your king in check, even from an unseen attacker. A ! warns of an unseen threat; a + marks an unseen opponent under attack. Sliding pieces capture the first unseen enemy along their path; pawns stop before forward blockers.'],
};

function sprite(piece: Piece): string {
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

function clearInteraction() {
  cancelDrag();
  moveVersion++;
  movingAnimation?.cancel();
  movingAnimation = null;
  isMoving = false;
  selected = null;
  possibleMoves = [];
  lastMove = [];
  pendingPower = null;
  targetChoices = [];
  targetHints = new Set();
  if (powerDialog.open) powerDialog.close();
}

function setPowerHeading(title: string, description: string) {
  element<HTMLElement>('#power-title').textContent = title;
  element<HTMLElement>('#power-description').textContent = description;
}

function showSetup() {
  setPowerHeading('Set up your game', 'Choose how often each player receives a power-up. Both players will then ban one of five cards.');
  powerCards.replaceChildren();
  setupPanel.hidden = false;
  if (!powerDialog.open) powerDialog.showModal();
  element<HTMLSelectElement>('#power-interval').focus();
}

function showPowerCards() {
  setupPanel.hidden = true;
  powerCards.hidden = false;
  const banning = phase === 'ban';
  setPowerHeading(banning ? `${banned.length === 0 ? 'White' : 'Black'}: ban a power` : `${turn === 'white' ? 'White' : 'Black'}: choose a power`,
    banning ? 'Choose one card to remove from this game. Each player bans a different card.' : 'Choose one card to activate before making your regular move.');
  powerCards.replaceChildren();
  for (const id of banning ? draft : offered) {
    const power = powers.find(item => item.id === id)!;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'power-card';
    button.disabled = banning && banned.includes(id);
    const title = document.createElement('strong');
    title.textContent = power.name + (button.disabled ? ' · Banned' : '');
    const description = document.createElement('span');
    description.textContent = power.description;
    button.append(title, description);
    button.addEventListener('click', () => {
      if (phase === 'ban') {
        void sendAction({ type: 'ban', id });
      } else {
        const choices = remote?.targets[id] ?? [];
        if (choices.length) {
          beginPowerTarget(id);
        } else activatePower(id);
      }
    });
    powerCards.appendChild(button);
  }
  powerCards.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
}

const targetInstructions: Partial<Record<PowerId, string>> = {
  upgrade: 'Choose one of your highlighted pawns to upgrade.',
  sub: 'Choose a highlighted square where one of your pawns was captured.',
  scout: 'Choose any square to reveal the surrounding 3 × 3 area.',
  sentry: 'Choose one of your highlighted pieces to reveal the squares it attacks.',
  radar: 'Choose any square in the quadrant you want to scan.',
  watch: 'Choose one of your highlighted pieces to reveal the surrounding 5 × 5 area.',
  smoke: 'Choose one of your highlighted pieces to conceal.',
  decoy: 'Choose a highlighted visible empty square for your decoy.',
  fortify: 'Choose one of your highlighted pieces to protect.',
  leap: 'Choose one of your highlighted knights.',
  march: 'Choose one of your highlighted rooks.',
  shift: 'Choose one of your highlighted rooks.',
};

function beginPowerTarget(id: PowerId) {
  pendingPower = id;
  phase = 'target';
  targetChoices = remote?.targets[id] ?? [];
  targetHints = new Set(targetChoices.map(({ square }) => square.join(',')));
  element<HTMLElement>('#power-target-name').textContent = powers.find(power => power.id === id)!.name;
  element<HTMLElement>('#power-target-instruction').textContent = targetInstructions[id] ?? 'Choose a square on the board.';
  element<HTMLElement>('#power-target-error').textContent = '';
  powerDialog.close();
  render();
  const first = targetHints.values().next().value;
  if (first) {
    const [r, c] = first.split(',').map(Number);
    focusSquare(r, c);
  }
}

function choosePowerTarget(r: number, c: number) {
  if (phase !== 'target' || !pendingPower) return;
  const choice = targetChoices.find(({ square }) => square[0] === r && square[1] === c);
  if (!choice) {
    element<HTMLElement>('#power-target-error').textContent = 'This square cannot be used. Choose another or return to the cards.';
    return;
  }
  activatePower(pendingPower, choice.value, [r, c]);
}

function activatePower(id: PowerId, target?: string, targetSquare?: Square) {
  void targetSquare;
  void sendAction({ type: 'power', id, target });
}

function render() {
  if (!remote) return;
  const visible = new Set(remote.visible);
  const threatened = new Set(remote.threatened);
  const attacking = new Set(remote.attacking);
  const attackTargets = new Set(remote.attackTargets);
  const checked = remote.checked;
  const size = board.length;
  targetPrompt.hidden = phase !== 'target';
  boardElement.classList.toggle('flipped', remote.side === 'black');
  boardElement.classList.toggle('power-targeting', phase === 'target');
  if (phase === 'target') boardElement.setAttribute('aria-describedby', 'power-target-instruction');
  else boardElement.removeAttribute('aria-describedby');
  boardElement.style.setProperty('--board-size', String(size));
  boardElement.innerHTML = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    const square = document.createElement('button');
    const piece = board[r][c];
    const hidden = !visible.has(`${r},${c}`);
    const concealed = false;
    const hiddenPiece = hidden || concealed;
    const underThreat = threatened.has(`${r},${c}`);
    const threatensHidden = attacking.has(`${r},${c}`);
    const isAttackTarget = attackTargets.has(`${r},${c}`);
    const checkedKing = checked && piece?.side === remote.side && piece.type === 'king';
    const isMove = possibleMoves.some(([mr, mc]) => mr === r && mc === c);
    const isSelected = selected?.[0] === r && selected?.[1] === c;
    const isPowerTarget = phase === 'target' && targetHints.has(`${r},${c}`);
    const canDrag = phase === 'playing' && remote.joined && remote.side === turn && !gameOver && !!remote.options[`${r},${c}`]?.length;
    square.type = 'button';
    if (hidden) {
      square.style.setProperty('--fog-x', `${c / (size - 1) * 100}%`);
      square.style.setProperty('--fog-y', `${r / (size - 1) * 100}%`);
    }
    square.className = `square ${(r + c) % 2 ? 'square-dark' : 'square-light'}${hidden ? ' fogged' : ''}${underThreat ? ' threatened' : ''}${threatensHidden ? ' threatening' : ''}${checkedKing ? ' in-check' : ''}${isSelected ? ' selected' : ''}${canDrag ? ' can-drag' : ''}${isMove ? ' available' : ''}${lastMove.some(([mr, mc]) => mr === r && mc === c) && !hidden ? ' last-move' : ''}`;
    square.setAttribute('role', 'gridcell');
    square.setAttribute('aria-selected', String(isSelected));
    square.setAttribute('aria-disabled', String(phase === 'target' ? !isPowerTarget : !canDrag && !isMove));
    const quadrant = pendingPower === 'radar' ? `${r < size / 2 ? 'north' : 'south'}${c < size / 2 ? 'west' : 'east'} quadrant, ` : '';
    square.setAttribute('aria-label', `${squareName(board, r, c)}, ${quadrant}${hidden ? 'covered by fog' : isAttackTarget ? 'unseen threatened piece' : piece && !concealed ? `${piece.side} ${piece.decoy && piece.side === turn ? 'decoy' : piece.type}` : 'empty'}${isMove ? `, possible move${hiddenPiece ? ', outcome unknown in fog' : ''}` : ''}${isPowerTarget ? ', power target' : ''}${underThreat ? ', under threat from an unseen opponent' : ''}${threatensHidden ? ', threatening an unseen piece' : ''}${isAttackTarget && hidden ? ', contains an unseen threatened piece' : ''}${checkedKing ? ', in check' : ''}`);
    if (piece && !hiddenPiece) square.innerHTML = sprite(piece);
    if (isMove) square.insertAdjacentHTML('beforeend', `<span class="${piece && !hiddenPiece ? 'capture-ring' : 'move-dot'}" aria-hidden="true"></span>`);
    if (underThreat) square.insertAdjacentHTML('beforeend', '<span class="threat-marker" aria-hidden="true" title="Under threat from an unseen opponent">!</span>');
    if (threatensHidden) square.insertAdjacentHTML('beforeend', '<span class="attack-marker" aria-hidden="true" title="Threatening an unseen piece">+</span>');
    if (isAttackTarget) square.insertAdjacentHTML('beforeend', '<span class="hidden-target-marker" aria-hidden="true" title="An unseen piece is threatened here"></span>');
    if (checkedKing) square.insertAdjacentHTML('beforeend', '<span class="check-marker" aria-hidden="true">CHECK</span>');
    if (isPowerTarget && pendingPower !== 'scout' && pendingPower !== 'radar') square.insertAdjacentHTML('beforeend', '<span class="power-target-marker" aria-hidden="true"></span>');
    square.addEventListener('click', () => {
      if (phase === 'target') choosePowerTarget(r, c);
      else if (selected && possibleMoves.some(([mr, mc]) => mr === r && mc === c)) void attemptMove(r, c);
      else selectPiece(r, c);
    });
    boardElement.appendChild(square);
  }
  for (const side of ['white', 'black'] as const) {
    const indicator = element<HTMLDivElement>(`#${side}-indicator`);
    const active = side === turn && !gameOver;
    indicator.classList.toggle('active', active);
    indicator.classList.toggle('in-check', active && checked && side === remote.side);
    indicator.innerHTML = active ? `<span class="live-dot"></span> ${checked && side === remote.side ? 'In check' : side === remote.side ? 'Your turn' : 'Their turn'}` : gameOver ? 'Game over' : 'Waiting';
  }
  const status = gameOver ? moveNotice || 'Game over' : !remote.joined ? 'Waiting for your opponent' : remote.phase === 'setup' ? 'Setting up the game' : remote.phase === 'ban' ? 'Players are banning powers' : checked ? `${moveNotice ? `${moveNotice} ` : ''}Your king is in check.` : moveNotice || (turn === remote.side ? 'Your turn' : 'Waiting for your opponent');
  element<HTMLSpanElement>('#game-status').innerHTML = `<span class="live-dot"></span> ${status}`;
  element<HTMLElement>('#power-summary').textContent = `Each player bans one card. Choose a power every ${interval} moves per player.`;
}

async function animateMove(from: Square, to: Square): Promise<void> {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const source = boardElement.children[from[0] * board.length + from[1]];
  const target = boardElement.children[to[0] * board.length + to[1]];
  const piece = source.querySelector<SVGElement>('.piece');
  if (!piece || !target) return;
  const start = piece.getBoundingClientRect();
  const sourceRect = source.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const dx = targetRect.left - sourceRect.left;
  const dy = targetRect.top - sourceRect.top;
  const clone = piece.cloneNode(true) as SVGElement;
  clone.classList.add('moving-piece');
  Object.assign(clone.style, { left: `${start.left}px`, top: `${start.top}px`, width: `${start.width}px`, height: `${start.height}px` });
  document.body.appendChild(clone);
  piece.style.visibility = 'hidden';
  movingAnimation = clone.animate([
    { transform: 'translate(0, 0) scale(1)' },
    { transform: `translate(${dx / 2}px, ${dy / 2 - 8}px) scale(1.08)`, offset: 0.5 },
    { transform: `translate(${dx}px, ${dy}px) scale(1)` },
  ], { duration: 320, easing: 'ease-in-out' });
  try {
    await movingAnimation.finished;
  } catch {
    // Reset cancels an in-flight move.
  } finally {
    clone.remove();
    piece.style.visibility = '';
  }
}

function selectPiece(r: number, c: number): boolean {
  if (!remote || !remote.joined || remote.side !== turn || phase !== 'playing' || gameOver || isMoving || drag || sending) return false;
  if (selected?.[0] === r && selected[1] === c) return true;
  const piece = board[r][c];
  if (piece?.side !== turn) return false;
  const options = remote.options[`${r},${c}`] ?? [];
  if (!options.length) {
    moveNotice = 'This piece has no legal moves. Choose another piece.';
    render();
    return false;
  }
  selected = [r, c];
  possibleMoves = options;
  moveNotice = '';
  render();
  focusSquare(r, c);
  return true;
}

function invalidDrop() {
  moveNotice = 'Choose a highlighted square or another piece.';
  render();
  if (selected) focusSquare(...selected);
}

async function attemptMove(r: number, c: number, dragged = false) {
  if (gameOver || isMoving || !selected) return;
  if (!possibleMoves.some(([mr, mc]) => mr === r && mc === c)) {
    invalidDrop();
    return;
  }
  const from = selected;
  const version = ++moveVersion;
  isMoving = true;
  if (!dragged) await animateMove(from, [r, c]);
  if (version !== moveVersion) return;
  movingAnimation = null;
  isMoving = false;
  await sendAction({ type: 'move', from, to: [r, c] });
}

function focusSquare(r: number, c: number) {
  boardElement.querySelectorAll<HTMLButtonElement>('.square')[r * board.length + c]?.focus({ preventScroll: true });
}

function eventSquare(target: EventTarget | null): Square | null {
  if (!(target instanceof Element)) return null;
  const square = target.closest('.square');
  if (!square || square.parentElement !== boardElement) return null;
  const index = [...boardElement.children].indexOf(square);
  return [Math.floor(index / board.length), index % board.length];
}

function squareAtPoint(x: number, y: number): Square | null {
  const bounds = boardElement.getBoundingClientRect();
  if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return null;
  const row = Math.floor((y - bounds.top) / bounds.height * board.length);
  const col = Math.floor((x - bounds.left) / bounds.width * board.length);
  return remote?.side === 'black' ? [board.length - 1 - row, board.length - 1 - col] : [row, col];
}

function highlightPowerArea(target: EventTarget | null) {
  const square = eventSquare(target);
  if (phase !== 'target' || !square) return;
  const half = board.length / 2;
  const radius = pendingPower === 'scout' ? 1 : pendingPower === 'watch' ? 2 : 0;
  const canPreview = pendingPower === 'radar' || (radius > 0 && targetHints.has(square.join(',')));
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const within = pendingPower === 'radar'
      ? (r < half) === (square[0] < half) && (c < half) === (square[1] < half)
      : Math.abs(r - square[0]) <= radius && Math.abs(c - square[1]) <= radius;
    boardElement.children[r * board.length + c].classList.toggle('power-preview', canPreview && within);
  }
}

function cancelDrag() {
  if (!drag) return;
  const current = drag;
  drag = null;
  current.preview.remove();
  current.source.style.visibility = '';
  boardElement.classList.remove('dragging');
  boardElement.querySelector('.drop-target')?.classList.remove('drop-target');
  if (boardElement.hasPointerCapture(current.pointerId)) boardElement.releasePointerCapture(current.pointerId);
}

function showDialog(content: DialogContent) {
  element<HTMLElement>('#dialog-kicker').textContent = content[0];
  element<HTMLElement>('#dialog-symbol').textContent = content[1];
  element<HTMLElement>('#dialog-title').textContent = content[2];
  element<HTMLElement>('#dialog-copy').textContent = content[3];
  dialog.showModal();
}

element<HTMLButtonElement>('#reset-button').addEventListener('click', () => { location.href = location.pathname; });
boardElement.addEventListener('pointerover', event => highlightPowerArea(event.target));
boardElement.addEventListener('focusin', event => highlightPowerArea(event.target));
boardElement.addEventListener('pointerleave', () => boardElement.querySelectorAll('.power-preview').forEach(square => square.classList.remove('power-preview')));
boardElement.addEventListener('pointerdown', event => {
  if (phase !== 'playing' || !event.isPrimary || event.button !== 0) return;
  const square = eventSquare(event.target);
  if (square && selected && possibleMoves.some(([r, c]) => r === square[0] && c === square[1])) return;
  if (!square || !selectPiece(...square)) return;
  const source = boardElement.children[square[0] * board.length + square[1]].querySelector<SVGElement>('.piece');
  if (!source) throw new Error('Selected piece is missing its sprite');
  event.preventDefault();
  const bounds = source.getBoundingClientRect();
  const preview = source.cloneNode(true) as SVGElement;
  preview.classList.add('moving-piece', 'dragging-piece');
  Object.assign(preview.style, { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`, visibility: 'hidden' });
  document.body.appendChild(preview);
  drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, source, preview, moved: false };
  boardElement.setPointerCapture(event.pointerId);
});
boardElement.addEventListener('pointermove', event => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  event.preventDefault();
  drag.moved = true;
  drag.source.style.visibility = 'hidden';
  drag.preview.style.visibility = '';
  drag.preview.style.transform = `translate(${dx}px, ${dy}px)`;
  boardElement.classList.add('dragging');
  boardElement.querySelector('.drop-target')?.classList.remove('drop-target');
  const target = squareAtPoint(event.clientX, event.clientY);
  if (target && possibleMoves.some(([r, c]) => r === target[0] && c === target[1])) {
    boardElement.children[target[0] * board.length + target[1]].classList.add('drop-target');
  }
});
boardElement.addEventListener('pointerup', event => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const moved = drag.moved;
  const target = squareAtPoint(event.clientX, event.clientY);
  cancelDrag();
  if (!moved) return;
  if (target) void attemptMove(...target, true);
  else invalidDrop();
});
for (const name of ['pointercancel', 'lostpointercapture'] as const) {
  boardElement.addEventListener(name, event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    cancelDrag();
    moveNotice = 'Drag cancelled. Choose a destination or another piece.';
    render();
    if (selected) focusSquare(...selected);
  });
}
boardElement.addEventListener('keydown', event => {
  if ((phase !== 'playing' && phase !== 'target') || gameOver || isMoving || drag) return;
  const square = eventSquare(event.target);
  if (!square) return;
  const directions: Record<string, Square> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  const direction = directions[event.key];
  if (direction) {
    event.preventDefault();
    const orientation = remote?.side === 'black' ? -1 : 1;
    focusSquare(Math.max(0, Math.min(board.length - 1, square[0] + direction[0] * orientation)), Math.max(0, Math.min(board.length - 1, square[1] + direction[1] * orientation)));
  } else if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault();
    if (phase === 'target') choosePowerTarget(...square);
    else if (board[square[0]][square[1]]?.side === turn) selectPiece(...square);
    else if (selected) void attemptMove(...square);
  }
});
element<HTMLButtonElement>('#help-button').addEventListener('click', () => showDialog(powerInfo.help));
element<HTMLButtonElement>('#setup-start').addEventListener('click', () => {
  void sendAction({ type: 'setup', interval: Number(element<HTMLSelectElement>('#power-interval').value) });
});
element<HTMLButtonElement>('#power-back').addEventListener('click', () => {
  phase = 'choice';
  pendingPower = null;
  targetChoices = [];
  targetHints.clear();
  render();
  showPowerCards();
  powerDialog.showModal();
  powerCards.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
});
powerDialog.addEventListener('cancel', event => event.preventDefault());
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
async function request(path: string, method = 'GET', data?: unknown) {
  const response = await fetch(path, {
    method,
    headers: { ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || 'Unable to reach the game.'), { status: response.status });
  return result;
}

function showError(error: unknown) {
  const message = error instanceof Error ? error.message : 'Connection failed.';
  element<HTMLElement>('#connection-status').textContent = message;
  element<HTMLElement>('#power-error').textContent = message;
}

async function sendAction(action: MatchAction) {
  if (sending || !roomId) return;
  sending = true;
  requestGeneration++;
  try {
    element<HTMLElement>('#power-error').textContent = '';
    await request(`/api/rooms/${roomId}/action`, 'POST', action);
    clearInteraction();
    await refresh(true);
  } catch (error) {
    showError(error);
  } finally {
    sending = false;
  }
}

async function refresh(force = false) {
  if (!roomId || !secret || isMoving || (sending && !force)) return;
  const generation = requestGeneration;
  try {
    const next: RemoteView = await request(`/api/rooms/${roomId}`);
    if (generation !== requestGeneration) return;
    const changed = !remote || JSON.stringify(next) !== JSON.stringify(remote);
    remote = next;
    if (next.phase === 'over') stopPolling();
    element<HTMLElement>('#connection-status').textContent = !next.joined ? 'Waiting for your opponent to join.' : next.online ? 'Opponent connected' : 'Opponent disconnected — waiting for them to return.';
    element<HTMLElement>('#your-seat').textContent = `You are ${next.side}.`;
    if (!changed) return;
    board = next.board;
    turn = next.turn;
    gameOver = next.phase === 'over';
    moveNotice = next.notice;
    lastMove = next.lastMove;
    banned = next.banned;
    draft = next.draft;
    offered = next.offered;
    interval = next.interval;
    const myBan = next.phase === 'ban' && next.side === (next.banned.length ? 'black' : 'white');
    const actionable = next.joined && (next.phase === 'setup' && next.side === 'white' || myBan || next.phase === 'choice' && next.side === next.turn);
    if (phase !== 'target' || next.phase !== 'choice' || next.turn !== next.side) {
      phase = next.phase === 'over' ? 'playing' : next.phase;
      if (powerDialog.open) powerDialog.close();
      if (actionable && phase === 'setup') showSetup();
      else if (actionable && (phase === 'ban' || phase === 'choice')) {
        showPowerCards();
        powerDialog.showModal();
      }
    }
    render();
  } catch (error) {
    // The game expired or this seat is no longer valid; further polling cannot recover.
    if ([401, 404].includes((error as { status?: number }).status ?? 0)) stopPolling();
    showError(error);
  }
}

function stopPolling() {
  clearInterval(polling);
  polling = undefined;
}

async function start() {
  try {
    if (!roomId) {
      element<HTMLElement>('#lobby').hidden = false;
      element<HTMLElement>('.game').hidden = true;
      return;
    }
    if (!secret) {
      const joined = await request(`/api/rooms/${roomId}/join`, 'POST');
      secret = joined.token;
      localStorage.setItem(`night-gambit:${roomId}`, secret!);
    }
    element<HTMLElement>('#lobby').hidden = true;
    element<HTMLElement>('.game').hidden = false;
    const invite = new URL(location.pathname, location.href);
    invite.searchParams.set('game', roomId);
    element<HTMLInputElement>('#invite-link').value = invite.href;
    await refresh();
    stopPolling();
    if (remote?.phase !== 'over') polling = window.setInterval(() => { void refresh(); }, 1500);
  } catch (error) {
    element<HTMLElement>('#lobby').hidden = false;
    element<HTMLElement>('.game').hidden = true;
    showError(error);
  }
}

element<HTMLButtonElement>('#create-game').addEventListener('click', async () => {
  try {
    const created = await request('/api/rooms', 'POST');
    roomId = created.id;
    secret = created.token;
    localStorage.setItem(`night-gambit:${roomId}`, secret!);
    const url = new URL(location.href);
    url.searchParams.set('game', roomId!);
    history.replaceState(null, '', url);
    await start();
  } catch (error) { showError(error); }
});
element<HTMLButtonElement>('#copy-invite').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(element<HTMLInputElement>('#invite-link').value);
    element<HTMLElement>('#connection-status').textContent = 'Invite link copied.';
  } catch {
    element<HTMLElement>('#connection-status').textContent = 'Copy the invite link from the field.';
  }
});
clearInteraction();
void start();
