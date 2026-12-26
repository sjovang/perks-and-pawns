import '../styles.css';
import { applyResolvedMove, hiddenAttacks, hiddenAttackTargets, hiddenThreats, inCheck, initialBoard, legalMoves, moveOptions, resolveMove, visibleSquares, type Board, type Piece, type PieceType, type Side, type Square } from './game';
import { applyPower, boardTargets, eligiblePowers, finishTurn, hasLegalMove, isPowerDue, powers, sample, squareName, targets, type CapturedPawn, type PowerId, type PowerState } from './powerups';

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
let captured: CapturedPawn[];
let reveal: Set<string>;
let banned: PowerId[];
let draft: PowerId[];
let offered: PowerId[];
let pendingPower: PowerId | null;
let targetChoices: { square: Square; value: string }[];
let targetHints: Set<string>;
let phase: 'setup' | 'ban' | 'choice' | 'target' | 'playing';
let interval = 6;
let moveCounts: Record<Side, number>;
let rewarded: Record<Side, number>;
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
  help: ['FIELD MANUAL / 01', '✳', 'INTO THE FOG', 'Click a movable piece, then a highlighted square, or drag it there. You can select a different piece before moving. Pieces with no legal moves cannot be selected. With a keyboard, use Space to select, arrow keys to choose a square, and Space to move or select another piece. You cannot leave your king in check, even from an unseen attacker. A checked king is marked CHECK. A ! warns of an unseen threat; a + marks your attacking piece and the square of an unseen opponent, without revealing its identity. Sliding pieces capture the first unseen enemy along their path; pawns stop before forward blockers. Only an actual move ends your turn. Pass the screen between turns!'],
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

function reset() {
  cancelDrag();
  moveVersion++;
  movingAnimation?.cancel();
  movingAnimation = null;
  isMoving = false;
  board = initialBoard();
  turn = 'white';
  selected = null;
  possibleMoves = [];
  lastMove = [];
  gameOver = false;
  moveNotice = '';
  captured = [];
  reveal = new Set();
  banned = [];
  draft = [];
  offered = [];
  pendingPower = null;
  targetChoices = [];
  targetHints = new Set();
  moveCounts = { white: 0, black: 0 };
  rewarded = { white: 0, black: 0 };
  phase = 'setup';
  if (dialog.open) dialog.close();
  if (powerDialog.open) powerDialog.close();
  render();
  showSetup();
}

function powerState(): PowerState {
  return { board, captured, reveal, message: '' };
}

function setPowerHeading(title: string, description: string) {
  element<HTMLElement>('#power-title').textContent = title;
  element<HTMLElement>('#power-description').textContent = description;
}

function showSetup() {
  setPowerHeading('Set up your game', 'Choose how often each player receives a power-up. Both players will then ban one of five cards.');
  powerCards.replaceChildren();
  setupPanel.hidden = false;
  powerDialog.showModal();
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
        banned.push(id);
        if (banned.length === 2) {
          phase = 'playing';
          powerDialog.close();
          render();
          focusSquare(7, 4);
        } else showPowerCards();
      } else {
        const choices = targets(id, powerState(), turn);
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
  targetChoices = boardTargets(id, powerState(), turn);
  targetHints = new Set(targetChoices.map(({ square }) => square.join(',')));
  if (id === 'sub') {
    targetHints = new Set(captured.filter(pawn => pawn.side === turn).map(pawn => pawn.square.join(',')));
  } else if (id === 'decoy') {
    const visible = visibleSquares(board, turn, reveal);
    targetHints = new Set();
    for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
      const piece = board[r][c];
      if (visible.has(`${r},${c}`) && (!piece || (piece.side !== turn && piece.concealed && !reveal.has(`${r},${c}`)))) targetHints.add(`${r},${c}`);
    }
  }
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
  const result = applyPower(powerState(), turn, id, target);
  board = result.board;
  captured = result.captured;
  reveal = result.reveal;
  moveNotice = result.message;
  lastMove = [];
  phase = 'playing';
  pendingPower = null;
  targetChoices = [];
  targetHints.clear();
  if (powerDialog.open) powerDialog.close();
  adjudicate();
  render();
  if (!gameOver) focusSquare(...(targetSquare ?? [0, 0]));
}

function adjudicate() {
  if (!hasLegalMove(board, turn)) {
    gameOver = true;
    moveNotice = inCheck(board, turn) ? `${turn === 'white' ? 'Black' : 'White'} wins by checkmate.` : 'Draw by stalemate.';
  }
}

function startTurn() {
  if (isPowerDue(moveCounts[turn], interval, rewarded[turn])) {
    rewarded[turn] = moveCounts[turn];
    offered = sample(eligiblePowers(powerState(), turn, banned), 2);
    if (offered.length !== 2) throw new Error('Not enough eligible power-ups to offer a choice');
    phase = 'choice';
    showPowerCards();
    powerDialog.showModal();
    return;
  }
  adjudicate();
}

function render() {
  const visible = visibleSquares(board, turn, reveal);
  const threatened = hiddenThreats(board, turn, reveal);
  const attacking = hiddenAttacks(board, turn, reveal);
  const attackTargets = hiddenAttackTargets(board, turn, reveal);
  const checked = inCheck(board, turn);
  const size = board.length;
  targetPrompt.hidden = phase !== 'target';
  boardElement.classList.toggle('power-targeting', phase === 'target');
  if (phase === 'target') boardElement.setAttribute('aria-describedby', 'power-target-instruction');
  else boardElement.removeAttribute('aria-describedby');
  boardElement.style.setProperty('--board-size', String(size));
  boardElement.innerHTML = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    const square = document.createElement('button');
    const piece = board[r][c];
    const hidden = !visible.has(`${r},${c}`);
    const concealed = !!piece?.concealed && piece.side !== turn && !reveal.has(`${r},${c}`);
    const hiddenPiece = hidden || concealed;
    const underThreat = threatened.has(`${r},${c}`);
    const threatensHidden = attacking.has(`${r},${c}`);
    const isAttackTarget = attackTargets.has(`${r},${c}`);
    const checkedKing = checked && piece?.side === turn && piece.type === 'king';
    const isMove = possibleMoves.some(([mr, mc]) => mr === r && mc === c);
    const isSelected = selected?.[0] === r && selected?.[1] === c;
    const isPowerTarget = phase === 'target' && targetHints.has(`${r},${c}`);
    const canDrag = phase === 'playing' && !gameOver && piece?.side === turn && !piece.decoy && legalMoves(board, r, c).length > 0;
    square.type = 'button';
    if (hidden) {
      square.style.setProperty('--fog-x', `${c / (size - 1) * 100}%`);
      square.style.setProperty('--fog-y', `${r / (size - 1) * 100}%`);
    }
    square.className = `square ${(r + c) % 2 ? 'square-dark' : 'square-light'}${hidden ? ' fogged' : ''}${underThreat ? ' threatened' : ''}${threatensHidden ? ' threatening' : ''}${checkedKing ? ' in-check' : ''}${isSelected ? ' selected' : ''}${canDrag ? ' can-drag' : ''}${isMove ? ' available' : ''}${lastMove.some(([mr, mc]) => mr === r && mc === c) && !hidden ? ' last-move' : ''}`;
    square.setAttribute('role', 'gridcell');
    square.setAttribute('aria-selected', String(isSelected));
    square.setAttribute('aria-disabled', String(phase === 'target' ? !isPowerTarget : piece?.side === turn && !canDrag));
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
    indicator.classList.toggle('in-check', active && checked);
    indicator.innerHTML = active ? `<span class="live-dot"></span> ${checked ? 'In check' : 'Your turn'}` : gameOver ? 'Game over' : 'Waiting';
  }
  const status = gameOver ? moveNotice || 'Game over' : checked ? `${moveNotice ? `${moveNotice} ` : ''}Your king is in check. Make a legal move.` : moveNotice || 'Game in progress';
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
  if (phase !== 'playing' || gameOver || isMoving || drag) return false;
  if (selected?.[0] === r && selected[1] === c) return true;
  const piece = board[r][c];
  if (piece?.side !== turn) return false;
  if (!legalMoves(board, r, c).length) {
    moveNotice = 'This piece has no legal moves. Choose another piece.';
    render();
    return false;
  }
  const options = moveOptions(board, r, c, reveal);
  if (!options.length) {
    moveNotice = 'This piece has no available moves. Choose another piece.';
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
  const destination = resolveMove(board, from, [r, c], reveal);
  if (!destination) {
    moveNotice = 'Move blocked. Choose a legal move or another piece.';
    render();
    focusSquare(...selected);
    return;
  }
  const [toRow, toCol] = destination;
  const version = ++moveVersion;
  isMoving = true;
  if (!dragged) await animateMove(from, destination);
  if (version !== moveVersion) return;
  movingAnimation = null;
  isMoving = false;
  const result = applyResolvedMove(board, from, destination);
  if (!result) throw new Error('Resolved move became illegal before it could be applied');
  if (result.capture?.piece.type === 'pawn' && !result.capture.piece.decoy) captured.push({ side: result.capture.piece.side, square: result.capture.square });
  delete result.piece.ability;
  delete result.piece.concealed;
  if (result.piece.type === 'pawn' && (toRow === 0 || toRow === board.length - 1)) board[toRow][toCol] = { ...result.piece, type: 'queen', upgraded: false };
  lastMove = [from, destination];
  moveNotice = toRow !== r || toCol !== c ? `Move stopped at ${squareName(board, toRow, toCol)}.` : '';
  selected = null;
  possibleMoves = [];
  moveCounts[turn]++;
  finishTurn(board, turn);
  reveal.clear();
  turn = turn === 'white' ? 'black' : 'white';
  startTurn();
  render();
  if (phase === 'playing') focusSquare(toRow, toCol);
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
  return [Math.floor((y - bounds.top) / bounds.height * board.length), Math.floor((x - bounds.left) / bounds.width * board.length)];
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

element<HTMLButtonElement>('#reset-button').addEventListener('click', reset);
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
    focusSquare(Math.max(0, Math.min(board.length - 1, square[0] + direction[0])), Math.max(0, Math.min(board.length - 1, square[1] + direction[1])));
  } else if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault();
    if (phase === 'target') choosePowerTarget(...square);
    else if (board[square[0]][square[1]]?.side === turn) selectPiece(...square);
    else if (selected) void attemptMove(...square);
  }
});
element<HTMLButtonElement>('#help-button').addEventListener('click', () => showDialog(powerInfo.help));
element<HTMLButtonElement>('#setup-start').addEventListener('click', () => {
  interval = Number(element<HTMLSelectElement>('#power-interval').value);
  draft = sample(powers.map(power => power.id), 5);
  phase = 'ban';
  showPowerCards();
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
reset();
