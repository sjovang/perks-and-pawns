import { bishopBankSquares, boardBorder, completeMove, distinctMoves, hasLegalMove, INITIAL_BOARD_SIZE, inCheck, legalMoves, moves, pawnAttackSquares, pieceTypes, visibleSquares, type Board, type Piece, type Side, type Square } from './game';
export { finishTurn, hasLegalMove } from './game';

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
  { id: 'fortify', name: 'Fortify', description: 'Prevent captures of a non-king piece until your next turn. Super Sub can still replace it.' },
  { id: 'leap', name: "Knight's Leap", description: 'Give a knight an optional one-square orthogonal move until it moves.' },
  { id: 'march', name: 'Long March', description: 'Let a rook jump over one friendly piece until it moves.' },
  { id: 'shift', name: 'Diagonal Shift', description: 'Give a rook an optional one-square diagonal move until it moves.' },
  { id: 'royal', name: 'Royal Recon', description: 'Reveal the squares around the enemy king for this move.' },
  { id: 'crossroads', name: 'Crossroads', description: 'Reveal an entire rank and file for this move. Choose where they cross.' },
  { id: 'field-promotion', name: 'Field Promotion', description: "Turn one of your pawns on the opponent's half into a knight." },
  { id: 'detour', name: "Bishop's Detour", description: 'Let a bishop move or capture one square straight until it moves.' },
  { id: 'bank-shot', name: 'Bank Shot', description: 'Let a bishop bounce its diagonal move off one board edge until it moves.' },
  { id: 'backstrike', name: 'Backstrike', description: 'Let a pawn capture one square diagonally backward until it moves.' },
] as const;

const tacticalPowers = pieceTypes.flatMap(piece => (['sentry', 'radar'] as const).map(art => ({
  id: `${piece}-${art}` as const, piece, art,
  name: `${piece[0].toUpperCase()}${piece.slice(1)}’s ${art === 'sentry' ? 'Sentry' : 'Radar'}`,
  description: art === 'sentry'
    ? `See which visible pieces attack your ${piece}’s destinations.`
    : `Preview the number of opponent replies after each ${piece} move, based on visible information.`,
})));
export type PowerId = typeof powers[number]['id'] | typeof tacticalPowers[number]['id'];
export function powerDetails(id: PowerId) {
  const power = powers.find(item => item.id === id) ?? tacticalPowers.find(item => item.id === id);
  if (!power) throw new Error(`Unknown power: ${id}`);
  return power;
}
export function isPowerId(value: unknown): value is PowerId {
  return powers.some(power => power.id === value) || tacticalPowers.some(power => power.id === value);
}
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
  return (inCheck(board, side) || !inCheck(copy, side)) && hasLegalMove(copy, side);
}

function attackedSquares(board: Board, row: number, col: number): Square[] {
  const piece = board[row][col]!;
  if (piece.type === 'pawn') return pawnAttackSquares(board, row, col, piece);
  if (piece.type === 'bishop' && piece.ability === 'bishop-bank') return bishopBankSquares(board, row, col);
  const result: Square[] = [];
  const inside = (r: number, c: number) => r >= 0 && c >= 0 && r < board.length && c < board.length;
  const add = (r: number, c: number) => { if (inside(r, c)) result.push([r, c]); };
  if (piece.type === 'knight') {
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
  const tactic = tacticalPowers.find(power => power.id === id);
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
      (tactic && state.fogOfWar === false && own && piece.type === tactic.piece && legalMoves(board, r, c).length > 0) ||
      (id === 'decoy' && !piece && (!visible || visible.has(`${r},${c}`)) &&
        isSafeAfterPlacement(board, side, [r, c], { side, type: 'pawn', decoy: true, decoyTurns: 2 })) ||
      (id === 'upgrade' && own && piece.type === 'pawn' && !piece.upgraded) ||
      (id === 'field-promotion' && own && piece.type === 'pawn' && opponentHalf &&
        isSafeAfterPlacement(board, side, [r, c], { side, type: 'knight' })) ||
      (id === 'sentry' && own) ||
      (id === 'watch' && own) ||
      (id === 'smoke' && own && piece.type !== 'king' && !piece.concealed) ||
      (id === 'fortify' && own && piece.type !== 'king' && !piece.fortified) ||
      (id === 'leap' && own && piece.type === 'knight' && !piece.ability) ||
      ((id === 'detour' || id === 'bank-shot') && own && piece.type === 'bishop' && !piece.ability) ||
      (id === 'backstrike' && own && piece.type === 'pawn' && !piece.ability) ||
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

export function isUntargetedPower(id: PowerId): boolean {
  return id === 'recon' || id === 'royal' || id === 'expand';
}

/** Whether a card can be played now. Held cards can become unplayable, for example when their only target is captured. */
export function canPlayPower(state: PowerState, side: Side, id: PowerId): boolean {
  if (state.fogOfWar === false && fogPowers.has(id)) return false;
  return isUntargetedPower(id) || targets(id, state, side).length > 0;
}

export function eligiblePowers(state: PowerState, side: Side, banned: readonly PowerId[]): PowerId[] {
  return matchPowerIds(state.fogOfWar).filter(id => !banned.includes(id) && canPlayPower(state, side, id));
}

export function powerOfferPool(
  state: PowerState, side: Side, banned: readonly PowerId[], used: readonly PowerId[],
  random = Math.random, pending?: readonly PowerId[],
) {
  const playable = eligiblePowers(state, side, banned);
  const unused = playable.filter(id => !used.includes(id));
  const refreshed = unused.length < 2;
  const available = refreshed ? playable : unused;
  const offered = refreshed ? [...unused] : [];
  const fill = (ids: PowerId[]) => {
    const candidates = ids.filter(id => !offered.includes(id));
    const ordered = pending
      ? [...new Set([...pending.filter(id => candidates.includes(id)), ...candidates])]
      : sample(candidates, 2, random);
    offered.push(...ordered.slice(0, 2 - offered.length));
  };
  fill(available);
  if (offered.length < 2) {
    // Only clear-board games can exhaust the entire pool: fog supplies several untargeted cards.
    const types = pieceTypes.filter(type => state.board.some((rank, r) => rank.some((piece, c) =>
      piece?.side === side && piece.type === type && legalMoves(state.board, r, c).length)));
    const piece = pending ? types[0] : sample(types, 1, random)[0];
    fill(tacticalPowers.filter(power => power.piece === piece).map(power => power.id));
  }
  return { offered, refreshed };
}

function tacticalPreview(board: Board, side: Side, from: Square, art: 'sentry' | 'radar'): string {
  // Even with fog off, the other seat's flags (including decoys) are private.
  const visible = board.map(rank => rank.map(piece => piece && piece.side !== side ? { side: piece.side, type: piece.type } : piece));
  const name = (square: Square) => squareName(board.length, ...square);
  if (art === 'sentry') {
    const destinations = moves(visible, ...from).filter(([r, c]) => visible[r][c]?.side !== side);
    visible[from[0]][from[1]] = null;
    const attacks = destinations.map(to => {
      const attackers = visible.flatMap((rank, r) => rank.flatMap((piece, c) =>
        piece && piece.side !== side && attackedSquares(visible, r, c).some(([row, col]) => row === to[0] && col === to[1])
          ? [`${piece.type} ${name([r, c])}`] : []));
      return `${name(to)}: ${attackers.join(', ') || 'none'}`;
    });
    return `Visible attackers · ${attacks.join(' · ')}`;
  }
  const replies = distinctMoves(visible, from).map(move => {
    const next = visible.map(rank => rank.slice());
    const result = completeMove(next, move);
    let count = 0;
    next.forEach((rank, r) => rank.forEach((piece, c) => {
      if (piece && piece.side !== side) count += distinctMoves(next, [r, c]).length;
    }));
    const label = result.rook ? `Castle ${name(result.to)}` : name(result.to);
    return `${label}${move.promotion ? `=${move.promotion}` : ''}: ${count}`;
  });
  return `Projected replies from visible pieces · ${replies.join(' · ') || 'No moves on the visible board'}`;
}

export function applyPower(state: PowerState, side: Side, id: PowerId, target?: string): PowerState {
  const power = powerDetails(id);
  const choices = targets(id, state, side);
  const untargeted = isUntargetedPower(id);
  if ((state.fogOfWar === false && fogPowers.has(id)) || (!untargeted && !choices.length)) throw new Error(`Power is unavailable: ${id}`);
  if (untargeted ? target !== undefined : !choices.some(choice => choice.value === target)) throw new Error(`Invalid target for ${id}`);
  let board = state.board.map(rank => rank.map(piece => piece ? { ...piece } : null));
  let captured = state.captured.map(pawn => ({ ...pawn, square: [...pawn.square] as Square }));
  let reveal = new Set(state.reveal);
  let message = power.name + ' activated.';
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
    if ('art' in power) message = tacticalPreview(board, side, [r, c], power.art);
    else if (id === 'scout' || id === 'watch') addArea(r, c, id === 'scout' ? 1 : 2);
    else if (id === 'crossroads') for (const key of crossroadsSquares(board.length, [r, c])) reveal.add(key);
    else if (id === 'sentry') for (const [mr, mc] of attackedSquares(board, r, c)) reveal.add(`${mr},${mc}`);
    else if (id === 'decoy') board[r][c] = { side, type: 'pawn', decoy: true, decoyTurns: 2 };
    else if (piece) {
      if (id === 'upgrade') piece.upgraded = true;
      else if (id === 'field-promotion') {
        piece.type = 'knight';
        delete piece.upgraded;
        delete piece.ability;
        delete piece.enPassantVulnerable;
      }
      else if (id === 'smoke') piece.concealed = 2;
      else if (id === 'fortify') piece.fortified = true;
      else if (id === 'leap') piece.ability = 'knight-leap';
      else if (id === 'detour') piece.ability = 'bishop-detour';
      else if (id === 'bank-shot') piece.ability = 'bishop-bank';
      else if (id === 'backstrike') piece.ability = 'pawn-backstrike';
      else if (id === 'march') piece.ability = 'long-march';
      else if (id === 'shift') piece.ability = 'diagonal-shift';
    }
  }
  return { board, captured, reveal, message };
}
