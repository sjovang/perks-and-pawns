import { applyResolvedMove, inCheck, initialBoard, legalMoves, resolveMove, type Board, type Piece, type Side, type Square } from './game';
import { applyPower, finishTurn, hasLegalMove, isPowerDue, powerOfferPool, powers, sample, type CapturedPawn, type PowerId, type PowerState } from './powerups';

type Position = {
  board: Board;
  captured: CapturedPawn[];
  reveal: string[];
  usedPowers: PowerId[];
  turn: Side;
  moveCounts: Record<Side, number>;
  rewarded: Record<Side, number>;
};

type Event =
  | { type: 'created'; at: string; interval: number; draft: PowerId[]; position: Position }
  | { type: 'ban'; at: string; side: Side; power: PowerId }
  | { type: 'offer'; at: string; side: Side; powers: PowerId[] }
  | { type: 'power'; at: string; side: Side; power: PowerId; target?: string; message: string; position: Position }
  | { type: 'move'; at: string; side: Side; requested: Square; from: Square; to: Square; capture: { piece: Piece; square: Square } | null; rook: { from: Square; to: Square } | null; position: Position }
  | { type: 'finished'; at: string; winner: Side | null; reason: 'checkmate' | 'stalemate' | 'resignation'; position: Position };

export type Match = Position & {
  interval: number;
  phase: 'ban' | 'playing' | 'power' | 'finished';
  draft: PowerId[];
  banned: PowerId[];
  offered: PowerId[];
  result: { winner: Side | null; reason: 'checkmate' | 'stalemate' | 'resignation' } | null;
  events: Event[];
};

export type MatchAction =
  | { type: 'ban'; power: PowerId }
  | { type: 'power'; power: PowerId; target?: string }
  | { type: 'move'; from: Square; to: Square }
  | { type: 'resign' };

const other = (side: Side): Side => side === 'white' ? 'black' : 'white';

function position(match: Match): Position {
  return structuredClone({
    board: match.board,
    captured: match.captured,
    reveal: match.reveal,
    usedPowers: match.usedPowers,
    turn: match.turn,
    moveCounts: match.moveCounts,
    rewarded: match.rewarded,
  });
}

function powerState(match: Match): PowerState {
  return { board: match.board, captured: match.captured, reveal: new Set(match.reveal), message: '' };
}

function finish(match: Match, winner: Side | null, reason: 'checkmate' | 'stalemate' | 'resignation', at: string) {
  match.phase = 'finished';
  match.result = { winner, reason };
  match.events.push({ type: 'finished', at, winner, reason, position: position(match) });
}

function adjudicate(match: Match, at: string) {
  if (!hasLegalMove(match.board, match.turn)) {
    const checked = inCheck(match.board, match.turn);
    finish(match, checked ? other(match.turn) : null, checked ? 'checkmate' : 'stalemate', at);
  }
}

export function createMatch(interval: number, at: string, random = Math.random): Match {
  if (![6, 8, 10].includes(interval)) throw new Error('Invalid power-up interval');
  const match: Match = {
    board: initialBoard(), captured: [], reveal: [], usedPowers: [], turn: 'white',
    moveCounts: { white: 0, black: 0 }, rewarded: { white: 0, black: 0 },
    interval, phase: 'ban', draft: sample(powers.map(power => power.id), 5, random),
    banned: [], offered: [], result: null, events: [],
  };
  match.events.push({ type: 'created', at, interval, draft: [...match.draft], position: position(match) });
  return match;
}

export function applyMatchAction(current: Match, side: Side, action: MatchAction, at: string, random = Math.random): Match {
  if (current.phase === 'finished') throw new Error('Game has finished');
  if (action.type !== 'resign' && side !== current.turn) throw new Error('Not your turn');
  const match = structuredClone(current);
  if (action.type === 'resign') {
    finish(match, other(side), 'resignation', at);
    return match;
  }
  if (action.type === 'ban') {
    if (match.phase !== 'ban' || !match.draft.includes(action.power) || match.banned.includes(action.power)) throw new Error('Invalid ban');
    match.banned.push(action.power);
    match.events.push({ type: 'ban', at, side, power: action.power });
    match.turn = other(side);
    if (match.banned.length === 2) match.phase = 'playing';
    return match;
  }
  if (action.type === 'power') {
    if (match.phase !== 'power' || !match.offered.includes(action.power)) throw new Error('Invalid power choice');
    const result = applyPower(powerState(match), side, action.power, action.target);
    match.board = result.board;
    match.captured = result.captured;
    match.reveal = [...result.reveal];
    match.usedPowers.push(action.power);
    match.offered = [];
    match.phase = 'playing';
    match.events.push({ type: 'power', at, side, power: action.power, ...(action.target === undefined ? {} : { target: action.target }), message: result.message, position: position(match) });
    adjudicate(match, at);
    return match;
  }
  if (match.phase !== 'playing') throw new Error('Cannot move now');
  const [row, col] = action.from;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= match.board.length || col >= match.board.length ||
      !action.to.every(Number.isInteger) || action.to.some(coordinate => coordinate < 0 || coordinate >= match.board.length)) throw new Error('Invalid square');
  if (match.board[row][col]?.side !== side || !legalMoves(match.board, row, col).length) throw new Error('Invalid piece');
  const destination = resolveMove(match.board, action.from, action.to, new Set(match.reveal));
  if (!destination) throw new Error('Invalid move');
  const applied = applyResolvedMove(match.board, action.from, destination);
  if (!applied) throw new Error('Resolved move became illegal');
  if (applied.capture?.piece.type === 'pawn' && !applied.capture.piece.decoy) {
    match.captured.push({ side: applied.capture.piece.side, square: applied.capture.square });
  }
  delete applied.piece.ability;
  delete applied.piece.concealed;
  if (applied.piece.type === 'pawn' && (destination[0] === 0 || destination[0] === match.board.length - 1)) {
    match.board[destination[0]][destination[1]] = { ...applied.piece, type: 'queen', upgraded: false };
  }
  match.moveCounts[side]++;
  finishTurn(match.board, side);
  match.reveal = [];
  match.turn = other(side);
  match.events.push({ type: 'move', at, side, requested: [...action.to], from: [...action.from], to: [...destination], capture: applied.capture, rook: applied.rook, position: position(match) });
  if (isPowerDue(match.moveCounts[match.turn], match.interval, match.rewarded[match.turn])) {
    const { available, refreshed } = powerOfferPool(powerState(match), match.turn, match.banned, match.usedPowers);
    if (refreshed) match.usedPowers = [];
    match.rewarded[match.turn] = match.moveCounts[match.turn];
    match.offered = sample(available, 2, random);
    match.phase = 'power';
    match.events.push({ type: 'offer', at, side: match.turn, powers: [...match.offered] });
  } else {
    adjudicate(match, at);
  }
  return match;
}
