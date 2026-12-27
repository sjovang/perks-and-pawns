import { boardBorder, INITIAL_BOARD_SIZE, inCheck, legalMoves, visibleSquares, type Board, type Piece, type Side, type Square } from './game';

export const powers = [
  { id: 'recon', name: 'Reconnaissance', description: 'Reveal the whole board for this move.' },
  { id: 'expand', name: 'Expanded battlefield', description: 'Add a one-square border around the current board.' },
  { id: 'upgrade', name: 'Über-pawn', description: 'Upgrade a pawn to advance or capture diagonally up to two squares.' },
  { id: 'sub', name: 'Super Sub', description: 'Return a captured pawn to its capture square, replacing any non-king piece there.' },
  { id: 'scout', name: 'Scout', description: 'Reveal a 3×3 area of your choice for this move.' },
  { id: 'sentry', name: 'Sentry', description: 'Reveal the squares attacked by a chosen piece for this move.' },
  { id: 'radar', name: 'Radar', description: 'Count enemy pieces in one quadrant, without revealing their locations.' },
  { id: 'watch', name: 'Night Watch', description: 'Reveal a 5×5 area around one of your pieces for this move.' },
  { id: 'smoke', name: 'Smoke Screen', description: 'Conceal a non-king piece from the opponent for two opposing moves or until it moves.' },
  { id: 'decoy', name: 'Decoy', description: 'Place a fake pawn on a visible empty square for two opposing moves.' },
  { id: 'fortify', name: 'Fortify', description: 'Protect a non-king piece from capture until your next turn.' },
  { id: 'leap', name: "Knight's Leap", description: 'Give a knight an optional one-square orthogonal move until it moves.' },
  { id: 'march', name: 'Long March', description: 'Let a rook jump over one friendly piece until it moves.' },
  { id: 'shift', name: 'Diagonal Shift', description: 'Give a rook an optional one-square diagonal move until it moves.' },
  { id: 'royal', name: 'Royal Recon', description: 'Reveal the squares around the enemy king for this move.' },
  { id: 'crossroads', name: 'Crossroads', description: 'Reveal an entire rank and file for this move. Choose where they cross.' },
  { id: 'field-promotion', name: 'Field Promotion', description: "Turn one of your pawns on the opponent's half into a knight." },
  { id: 'detour', name: "Bishop's Detour", description: 'Let a bishop move or capture one square straight until it moves.' },
] as const;

export type PowerId = typeof powers[number]['id'];
export type CapturedPawn = { side: Side; square: Square };
export type PowerState = { board: Board; captured: CapturedPawn[]; reveal: Set<string>; message: string; fogOfWar?: boolean };
export type PowerTarget = { value: string; label: string };

const fogPowers = new Set<PowerId>(['recon', 'scout', 'sentry', 'radar', 'watch', 'smoke', 'royal', 'crossroads']);

export function matchPowerIds(fogOfWar = true): PowerId[] {
  return powers.filter(({ id }) => fogOfWar || !fogPowers.has(id)).map(({ id }) => id);
}

export function isPowerDue(completedMoves: number, interval: number, lastRewarded: number): boolean {
  return completedMoves > 0 && completedMoves % interval === 0 && lastRewarded !== completedMoves;
}

function fileLetters(index: number): string {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = 'abcdefghijklmnopqrstuvwxyz'[(n - 1) % 26] + label;
  }
  return label;
}

export function squareFile(boardSize: number, col: number): string {
  const file = col - boardBorder(boardSize);
  return file < 0 ? `-${fileLetters(-file - 1)}` : fileLetters(file);
}

export function squareRank(boardSize: number, row: number): number {
  const rank = INITIAL_BOARD_SIZE + boardBorder(boardSize) - row;
  return rank > 0 ? rank : rank - 1;
}

export function squareName(boardSize: number, row: number, col: number): string {
  return `${squareFile(boardSize, col)}${squareRank(boardSize, row)}`;
}

export function crossroadsSquares(size: number, [row, col]: Square): Set<string> {
  const reveal = new Set<string>();
  for (let index = 0; index < size; index++) {
    reveal.add(`${row},${index}`);
    reveal.add(`${index},${col}`);
  }
  return reveal;
}

export function sample<T>(items: readonly T[], count: number, random = Math.random): T[] {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, count);
}

function isSafeAfterPlacement(board: Board, side: Side, square: Square, piece: Piece): boolean {
  const copy = board.map(rank => rank.slice());
  copy[square[0]][square[1]] = piece;
  return inCheck(board, side) || !inCheck(copy, side);
}

function attackedSquares(board: Board, row: number, col: number): Square[] {
  const piece = board[row][col]!;
  const result: Square[] = [];
  const inside = (r: number, c: number) => r >= 0 && c >= 0 && r < board.length && c < board.length;
  const add = (r: number, c: number) => { if (inside(r, c)) result.push([r, c]); };
  if (piece.type === 'pawn') {
    const dr = piece.side === 'white' ? -1 : 1;
    for (const dc of [-1, 1]) {
      add(row + dr, col + dc);
      if (piece.upgraded && inside(row + dr, col + dc) && !board[row + dr][col + dc]) add(row + 2 * dr, col + 2 * dc);
    }
  } else if (piece.type === 'knight') {
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) add(row + dr, col + dc);
    if (piece.ability === 'knight-leap') for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) add(row + dr, col + dc);
  } else {
    const orthogonal = [[-1,0],[1,0],[0,-1],[0,1]];
    const diagonal = [[-1,-1],[-1,1],[1,-1],[1,1]];
    const directions = piece.type === 'rook' ? orthogonal : piece.type === 'bishop' ? diagonal : [...orthogonal, ...diagonal];
    for (const [dr, dc] of directions) {
      let jumped = false;
      for (let distance = 1; distance < board.length; distance++) {
        const r = row + dr * distance, c = col + dc * distance;
        if (!inside(r, c)) break;
        add(r, c);
        const occupant = board[r][c];
        if (piece.type === 'king') break;
        if (occupant) {
          if (occupant.side === piece.side && piece.ability === 'long-march' && !jumped) jumped = true;
          else break;
        }
      }
    }
    if (piece.ability === 'diagonal-shift') for (const [dr, dc] of diagonal) add(row + dr, col + dc);
    if (piece.ability === 'bishop-detour') for (const [dr, dc] of orthogonal) add(row + dr, col + dc);
  }
  return result;
}

export function targets(id: PowerId, state: PowerState, side: Side): PowerTarget[] {
  const { board, captured } = state;
  const options: PowerTarget[] = [];
  const visible = state.fogOfWar === false ? null : visibleSquares(board, side);
  if (id === 'radar') return ['Northwest', 'Northeast', 'Southwest', 'Southeast'].map((label, index) => ({ value: String(index), label }));
  if (id === 'sub') return captured.flatMap((pawn, index) => {
    const [r, c] = pawn.square;
    const occupant = board[r]?.[c];
    if (pawn.side !== side || occupant?.type === 'king' || !isSafeAfterPlacement(board, side, pawn.square, { side, type: 'pawn' })) return [];
    return [{ value: String(index), label: `Pawn captured on ${squareName(board.length, r, c)}` }];
  });
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const piece = board[r][c];
    const own = piece?.side === side && !piece.decoy;
    const opponentHalf = side === 'white' ? r < board.length / 2 : r >= board.length / 2;
    const valid =
      id === 'scout' || id === 'crossroads' ||
      (id === 'decoy' && !piece && (!visible || visible.has(`${r},${c}`))) ||
      (id === 'upgrade' && own && piece.type === 'pawn' && !piece.upgraded) ||
      (id === 'field-promotion' && own && piece.type === 'pawn' && opponentHalf) ||
      (id === 'sentry' && own) ||
      (id === 'watch' && own) ||
      (id === 'smoke' && own && piece.type !== 'king' && !piece.concealed) ||
      (id === 'fortify' && own && piece.type !== 'king' && !piece.fortified) ||
      (id === 'leap' && own && piece.type === 'knight' && !piece.ability) ||
      (id === 'detour' && own && piece.type === 'bishop' && !piece.ability) ||
      ((id === 'march' || id === 'shift') && own && piece.type === 'rook' && !piece.ability);
    if (valid) options.push({ value: `${r},${c}`, label: `${squareName(board.length, r, c)}${own ? ` · ${piece.type}` : ''}` });
  }
  return options;
}

export function boardTargets(id: PowerId, state: PowerState, side: Side): { square: Square; value: string }[] {
  const choices = targets(id, state, side);
  if (id === 'radar') {
    const half = state.board.length / 2;
    return state.board.flatMap((rank, r) => rank.map((_, c) => ({
      square: [r, c] as Square,
      value: String((r >= half ? 2 : 0) + (c >= half ? 1 : 0)),
    })));
  }
  if (id === 'sub') return choices.map(choice => ({ square: state.captured[Number(choice.value)].square, value: choice.value }));
  return choices.map(choice => {
    const [r, c] = choice.value.split(',').map(Number);
    return { square: [r, c] as Square, value: choice.value };
  });
}

export function eligiblePowers(state: PowerState, side: Side, banned: readonly PowerId[]): PowerId[] {
  return matchPowerIds(state.fogOfWar).filter(id => {
    if (banned.includes(id)) return false;
    if (id === 'recon' || id === 'royal' || id === 'expand') return true;
    return targets(id, state, side).length > 0;
  });
}

export function powerOfferPool(state: PowerState, side: Side, banned: readonly PowerId[], used: readonly PowerId[]) {
  const unused = eligiblePowers(state, side, [...banned, ...used]);
  if (unused.length) return { available: unused, refreshed: false };
  const available = eligiblePowers(state, side, banned);
  if (!available.length) throw new Error('No unbanned power-ups are playable.');
  return { available, refreshed: true };
}

export function applyPower(state: PowerState, side: Side, id: PowerId, target?: string): PowerState {
  if (!eligiblePowers(state, side, []).includes(id)) throw new Error(`Power is unavailable: ${id}`);
  const choices = targets(id, state, side);
  if (choices.length && !choices.some(choice => choice.value === target)) throw new Error(`Invalid target for ${id}`);
  let board = state.board.map(rank => rank.map(piece => piece ? { ...piece } : null));
  let captured = state.captured.map(pawn => ({ ...pawn, square: [...pawn.square] as Square }));
  let reveal = new Set(state.reveal);
  let message: string = powers.find(power => power.id === id)!.name + ' activated.';
  const addArea = (row: number, col: number, radius: number) => {
    for (let r = Math.max(0, row - radius); r <= Math.min(board.length - 1, row + radius); r++)
      for (let c = Math.max(0, col - radius); c <= Math.min(board.length - 1, col + radius); c++) reveal.add(`${r},${c}`);
  };
  if (id === 'expand') {
    const size = board.length + 2;
    board = [Array<null>(size).fill(null), ...board.map(rank => [null, ...rank, null]), Array<null>(size).fill(null)];
    captured = captured.map(pawn => ({ ...pawn, square: [pawn.square[0] + 1, pawn.square[1] + 1] }));
    reveal = new Set([...reveal].map(key => {
      const [r, c] = key.split(',').map(Number);
      return `${r + 1},${c + 1}`;
    }));
  } else if (id === 'recon') {
    for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) reveal.add(`${r},${c}`);
  } else if (id === 'royal') {
    for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++)
      if (board[r][c]?.type === 'king' && board[r][c]?.side !== side) addArea(r, c, 1);
  } else if (id === 'radar') {
    const quadrant = Number(target), half = board.length / 2;
    let count = 0;
    for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++)
      if ((r >= half ? 2 : 0) + (c >= half ? 1 : 0) === quadrant && board[r][c]?.side === (side === 'white' ? 'black' : 'white')) count++;
    message = `Radar: ${count} enemy ${count === 1 ? 'piece' : 'pieces'} in the ${choices[quadrant].label.toLowerCase()} quadrant.`;
  } else if (id === 'sub') {
    const index = Number(target), pawn = captured[index];
    const [r, c] = pawn.square;
    const occupant = board[r][c];
    if (occupant?.type === 'pawn' && !occupant.decoy) captured.push({ side: occupant.side, square: [r, c] });
    board[r][c] = { side, type: 'pawn' };
    captured.splice(index, 1);
    message = `Super Sub: pawn returned to ${squareName(board.length, r, c)}. Make your regular move.`;
  } else {
    const [r, c] = target!.split(',').map(Number);
    const piece = board[r][c];
    if (id === 'scout' || id === 'watch') addArea(r, c, id === 'scout' ? 1 : 2);
    else if (id === 'crossroads') for (const key of crossroadsSquares(board.length, [r, c])) reveal.add(key);
    else if (id === 'sentry') for (const [mr, mc] of attackedSquares(board, r, c)) reveal.add(`${mr},${mc}`);
    else if (id === 'decoy') board[r][c] = { side, type: 'pawn', decoy: true, decoyTurns: 2 };
    else if (piece) {
      if (id === 'upgrade') piece.upgraded = true;
      else if (id === 'field-promotion') {
        piece.type = 'knight';
        delete piece.upgraded;
        delete piece.enPassantVulnerable;
      }
      else if (id === 'smoke') piece.concealed = 2;
      else if (id === 'fortify') piece.fortified = true;
      else if (id === 'leap') piece.ability = 'knight-leap';
      else if (id === 'detour') piece.ability = 'bishop-detour';
      else if (id === 'march') piece.ability = 'long-march';
      else if (id === 'shift') piece.ability = 'diagonal-shift';
    }
  }
  return { board, captured, reveal, message };
}

export function finishTurn(board: Board, movingSide: Side): void {
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    const piece = board[r][c];
    if (!piece || piece.side === movingSide) continue;
    if (piece.fortified) delete piece.fortified;
    if (piece.concealed) {
      piece.concealed--;
      if (!piece.concealed) delete piece.concealed;
    }
    if (piece.decoy) {
      piece.decoyTurns = (piece.decoyTurns ?? 2) - 1;
      if (!piece.decoyTurns) board[r][c] = null;
    }
  }
}

export function hasLegalMove(board: Board, side: Side): boolean {
  return board.some((rank, r) => rank.some((piece, c) => piece?.side === side && legalMoves(board, r, c).length > 0));
}
