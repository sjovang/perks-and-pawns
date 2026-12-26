import '../styles.css';
import { initialBoard, moves, visibleSquares, type Board, type Piece, type PieceType, type Side, type Square } from './game';

function element<T extends Element>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

const boardElement = element<HTMLDivElement>('#board');
const fogToggle = element<HTMLButtonElement>('#fog-toggle');
const dialog = element<HTMLDialogElement>('#info-dialog');
let board: Board;
let turn: Side;
let selected: Square | null;
let possibleMoves: Square[];
let fog = true;
let lastMove: Square[];
let gameOver: boolean;
let movingAnimation: Animation | null = null;
let moveVersion = 0;
let isMoving = false;

const sprites: Record<PieceType, string[]> = {
  pawn:   ['...........','....###....','...#####...','...#####...','....###....','....###....','...#####...','...#####...','..#######..','..#######..','.#########.','.#########.'],
  rook:   ['.##.###.##.','.##.###.##.','.#########.','..#######..','..#######..','..#######..','..#######..','..#######..','..#######..','.#########.','.#########.','.#########.'],
  knight: ['...........','...........','...........','...........','...........','...........','...........','...........','...........','...........','...........','...........'],
  bishop: ['.....#.....','....###....','...#####...','..###.###..','..##.####..','...#####...','....###....','...#####...','...#####...','..#######..','.#########.','.#########.'],
  queen:  ['.#...#...#.','###.###.###','.#########.','..#######..','..#######..','...#####...','...#####...','...#####...','..#######..','..#######..','.#########.','.#########.'],
  king:   ['....###....','.....#.....','...#####...','.....#.....','..#######..','..#######..','...#####...','...#####...','...#####...','..#######..','.#########.','.#########.'],
};

type DialogContent = [string, string, string, string];
const powerInfo: Record<string, DialogContent> = {
  intel: ['POWER PLAY / 01', '▤', 'INTELLIGENCE REPORT', 'A glimpse behind the curtain. This future power-up will reveal the whole board, giving you the information you need to plan your next move.'],
  expand: ['POWER PLAY / 02', '⊞', 'EXPAND THE BOARD', 'Make a little more room to play. This future power-up will grow the board from 8 × 8 to 10 × 10, opening up new possibilities.'],
  pawn: ['POWER PLAY / 03', '♟', 'ÜBER-PAWN', 'A humble pawn with not-so-humble ambitions. Its special ability is still being dreamed up, but expect it to punch above its weight.'],
  help: ['FIELD MANUAL / 01', '✳', 'INTO THE FOG', 'Select a piece, then select a highlighted square to move. Only squares near the active side’s pieces are visible through the fog. Pass the screen between turns! This early prototype uses basic piece movement; check, special moves, and power-ups are still to come.'],
};

function sprite(piece: Piece): string {
  const pixels = sprites[piece.type];
  const fill = piece.side === 'white' ? '#fff3da' : '#40364a';
  const light = piece.side === 'white' ? '#fffdf3' : '#8e7d98';
  const shadow = piece.side === 'white' ? '#8b6557' : '#211b2a';
  if (piece.type === 'knight') {
    return `<svg class="piece ${piece.side}" viewBox="0 0 16 16" aria-hidden="true" shape-rendering="crispEdges">
      <path d="M5 2h2V1h2v2h2v1h2v2h1v7h1v2H2v-2h2v-2h1V9H3v1H1V8h1V6h1V5h2V2z" fill="${shadow}" stroke="${shadow}" stroke-width="1.5" stroke-linejoin="miter"/>
      <path d="M5 2h2v2h2V3h2v1h2v2h1v7H4v-2h1V9H3v1H1V8h1V6h1V5h2z" fill="${fill}"/>
      <path d="M5 2h2v2h2V3h2v1h2v2h-2V5H6v1H4V5h1zM4 13h10v1H4z" fill="${light}"/>
      <path d="M5 6h2v2H5z" fill="${shadow}"/>
      <path d="M2 14h13v1H2z" fill="${shadow}"/>
    </svg>`;
  }
  let rects = '';
  pixels.forEach((line, y) => [...line].forEach((pixel, x) => {
    if (pixel !== '#') return;
    const edge = y === 0 || !pixels[y - 1]?.[x] || pixels[y - 1][x] === '.';
    const bottom = y === pixels.length - 1 || pixels[y + 1][x] === '.';
    rects += `<rect x="${x + 1}" y="${y + 1}" width="1" height="1" fill="${edge ? light : bottom ? shadow : fill}"/>`;
  }));
  const path = pixels.flatMap((line, y) => [...line].map((pixel, x) => pixel === '#' ? `M${x + 1} ${y + 1}h1v1h-1z` : '')).join('');
  return `<svg class="piece ${piece.side}" viewBox="0 0 13 14" aria-hidden="true" shape-rendering="crispEdges"><path d="${path}" stroke="${shadow}" stroke-width="1.1" stroke-linejoin="miter"/>${rects}</svg>`;
}

function reset() {
  moveVersion++;
  movingAnimation?.cancel();
  movingAnimation = null;
  isMoving = false;
  fogToggle.disabled = false;
  board = initialBoard();
  turn = 'white';
  selected = null;
  possibleMoves = [];
  lastMove = [];
  gameOver = false;
  render();
}

function render() {
  const visible = visibleSquares(board, turn);
  boardElement.innerHTML = '';
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const square = document.createElement('button');
    const piece = board[r][c];
    const hidden = fog && !visible.has(`${r},${c}`);
    const isMove = possibleMoves.some(([mr, mc]) => mr === r && mc === c);
    square.type = 'button';
    square.className = `square ${(r + c) % 2 ? 'square-dark' : 'square-light'}${hidden ? ' fogged' : ''}${selected?.[0] === r && selected?.[1] === c ? ' selected' : ''}${isMove ? ' available' : ''}${lastMove.some(([mr, mc]) => mr === r && mc === c) && !hidden ? ' last-move' : ''}`;
    square.setAttribute('role', 'gridcell');
    square.setAttribute('aria-label', `${'abcdefgh'[c]}${8-r}, ${hidden ? 'covered by fog' : piece ? `${piece.side} ${piece.type}` : 'empty'}${isMove ? ', available move' : ''}`);
    if (piece && !hidden) square.innerHTML = sprite(piece);
    if (isMove) square.insertAdjacentHTML('beforeend', `<span class="${piece && !hidden ? 'capture-ring' : 'move-dot'}"></span>`);
    square.addEventListener('click', () => selectSquare(r, c));
    boardElement.appendChild(square);
  }
  for (const side of ['white', 'black'] as const) {
    const indicator = element<HTMLDivElement>(`#${side}-indicator`);
    const active = side === turn && !gameOver;
    indicator.classList.toggle('active', active);
    indicator.innerHTML = active ? '<span class="live-dot"></span> Your turn' : gameOver ? 'Game over' : 'Waiting';
  }
  element<HTMLSpanElement>('#game-status').innerHTML = `<span class="live-dot"></span> ${gameOver ? 'Game over' : 'Game in progress'}`;
  fogToggle.classList.toggle('on', fog);
  fogToggle.setAttribute('aria-checked', String(fog));
  element<HTMLElement>('#fog-label').textContent = fog ? 'On' : 'Off';
}

async function animateMove(from: Square, to: Square): Promise<void> {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const source = boardElement.children[from[0] * 8 + from[1]];
  const target = boardElement.children[to[0] * 8 + to[1]];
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

async function selectSquare(r: number, c: number) {
  if (gameOver || isMoving) return;
  const piece = board[r][c];
  if (selected && possibleMoves.some(([mr, mc]) => mr === r && mc === c)) {
    const from = selected;
    const moving = board[from[0]][from[1]]!;
    const capturedKing = piece?.type === 'king';
    const version = ++moveVersion;
    isMoving = true;
    fogToggle.disabled = true;
    await animateMove(from, [r, c]);
    if (version !== moveVersion) return;
    movingAnimation = null;
    isMoving = false;
    fogToggle.disabled = false;
    board[r][c] = moving.type === 'pawn' && (r === 0 || r === 7) ? { ...moving, type: 'queen' } : moving;
    board[from[0]][from[1]] = null;
    lastMove = [from, [r, c]];
    selected = null;
    possibleMoves = [];
    if (capturedKing) {
      gameOver = true;
      render();
      showDialog(['SKIRMISH COMPLETE', '✳', `${turn.toUpperCase()} TAKES THE FIELD`, 'The king has been captured. Reset the board to play another skirmish.']);
      return;
    }
    turn = turn === 'white' ? 'black' : 'white';
  } else if (piece?.side === turn) {
    selected = [r, c];
    possibleMoves = moves(board, r, c);
  } else {
    selected = null;
    possibleMoves = [];
  }
  render();
}

function showDialog(content: DialogContent) {
  element<HTMLElement>('#dialog-kicker').textContent = content[0];
  element<HTMLElement>('#dialog-symbol').textContent = content[1];
  element<HTMLElement>('#dialog-title').textContent = content[2];
  element<HTMLElement>('#dialog-copy').textContent = content[3];
  dialog.showModal();
}

element<HTMLButtonElement>('#reset-button').addEventListener('click', reset);
fogToggle.addEventListener('click', () => { fog = !fog; render(); });
element<HTMLButtonElement>('#help-button').addEventListener('click', () => showDialog(powerInfo.help));
document.querySelectorAll<HTMLButtonElement>('[data-power]').forEach(button => button.addEventListener('click', () => {
  const content = powerInfo[button.dataset.power ?? ''];
  if (content) showDialog(content);
}));
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
reset();
