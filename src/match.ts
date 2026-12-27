import { initialBoard, other, type Board, type MoveInput, type Piece, type Promotion, type Side, type Square } from './game';
import { applyPower, isPowerDue, powerOfferPool, powers, sample, type CapturedPawn, type PowerId, type PowerState } from './powerups';
import { adjudicate, canOfferDraw, claimDraw, playMove, recordPower, resignation, startHistory, type DrawHistory, type Result } from './rules';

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
  | { type: 'pool-reset'; at: string }
  | { type: 'draw-offer'; at: string; side: Side }
  | { type: 'draw-response'; at: string; side: Side; accept: boolean }
  | { type: 'power'; at: string; side: Side; power: PowerId; target?: string; message: string; position: Position }
  | { type: 'move'; at: string; side: Side; requested: Square; from: Square; to: Square; promotion?: Promotion; capture: { piece: Piece; square: Square } | null; rook: { from: Square; to: Square } | null; position: Position }
  | { type: 'finished'; at: string; winner: Side | null; reason: Result['reason']; position: Position };

export type Match = Position & {
  interval: number;
  phase: 'ban' | 'playing' | 'power' | 'finished';
  draft: PowerId[];
  banned: PowerId[];
  offered: PowerId[];
  result: Result | null;
  history: DrawHistory;
  drawOffer: Side | null;
  events: Event[];
};

export type MatchAction =
  | { type: 'ban'; power: PowerId }
  | { type: 'power'; power: PowerId; target?: string }
  | ({ type: 'move' } & MoveInput)
  | { type: 'claim-draw'; move?: MoveInput }
  | { type: 'offer-draw' }
  | { type: 'respond-draw'; accept: boolean }
  | { type: 'resign' };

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

function finish(match: Match, { winner, reason }: Result, at: string) {
  match.phase = 'finished';
  match.offered = [];
  match.drawOffer = null;
  match.result = { winner, reason };
  match.events.push({ type: 'finished', at, winner, reason, position: position(match) });
}

export function createMatch(interval: number, at: string, random = Math.random): Match {
  if (![6, 8, 10].includes(interval)) throw new Error('Invalid power-up interval');
  const board = initialBoard();
  const match: Match = {
    board, captured: [], reveal: [], usedPowers: [], turn: 'white',
    drawOffer: null, history: startHistory({ board, turn: 'white', captured: [], banned: [] }),
    moveCounts: { white: 0, black: 0 }, rewarded: { white: 0, black: 0 },
    interval, phase: 'ban', draft: sample(powers.map(power => power.id), 5, random),
    banned: [], offered: [], result: null, events: [],
  };
  match.events.push({ type: 'created', at, interval, draft: [...match.draft], position: position(match) });
  return match;
}

export function applyMatchAction(current: Match, side: Side, action: MatchAction, at: string, random = Math.random): Match {
  if (current.phase === 'finished') throw new Error('Game has finished');
  const match = structuredClone(current);
  if (action.type === 'resign') {
    finish(match, resignation(match, side, 'resignation'), at);
    return match;
  }
  if (action.type === 'respond-draw') {
    if (match.drawOffer !== other(side)) throw new Error('There is no draw offer for you.');
    match.drawOffer = null;
    match.events.push({ type: 'draw-response', side, accept: action.accept, at });
    if (action.accept) finish(match, { winner: null, reason: 'agreement' }, at);
    return match;
  }
  if (side !== current.turn) throw new Error('Not your turn');
  if (match.drawOffer === other(side)) throw new Error('Respond to the draw offer first.');
  if (action.type === 'offer-draw') {
    if (match.phase !== 'playing' || match.drawOffer || !canOfferDraw(match.moveCounts[side], match.rewarded[side], match.interval)) {
      throw new Error('Cannot offer a draw now.');
    }
    match.drawOffer = side;
    match.events.push({ type: 'draw-offer', side, at });
    return match;
  }
  if (action.type === 'claim-draw') {
    if (match.phase === 'ban' || (action.move && match.phase !== 'playing')) throw new Error('Cannot claim a draw now.');
    const reason = claimDraw(match, match.history, action.move, new Set(match.reveal));
    finish(match, { winner: null, reason }, at);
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
    if (match.phase !== 'power' || !match.offered.includes(action.power) || match.banned.includes(action.power)) throw new Error('Invalid power choice');
    const result = applyPower(powerState(match), side, action.power, action.target);
    recordPower(match.history, action.power);
    match.board = result.board;
    match.captured = result.captured;
    match.reveal = [...result.reveal];
    match.usedPowers.push(action.power);
    match.offered = [];
    match.phase = 'playing';
    match.events.push({ type: 'power', at, side, power: action.power, ...(action.target === undefined ? {} : { target: action.target }), message: result.message, position: position(match) });
    return match;
  }
  if (match.phase !== 'playing') throw new Error('Cannot move now');
  const { move: applied } = playMove(match, match.history, action, new Set(match.reveal));
  match.moveCounts[side]++;
  match.reveal = [];
  match.events.push({ type: 'move', at, side, requested: [...action.to], from: [...action.from], to: [...applied.to],
    ...(action.promotion ? { promotion: action.promotion } : {}), capture: applied.capture, rook: applied.rook, position: position(match) });
  const result = adjudicate(match, match.history);
  if (result) finish(match, result, at);
  else if (isPowerDue(match.moveCounts[match.turn], match.interval, match.rewarded[match.turn])) {
    const { offered, refreshed } = powerOfferPool(powerState(match), match.turn, match.banned, match.usedPowers, random);
    if (refreshed) {
      match.usedPowers = [];
      match.events.push({ type: 'pool-reset', at });
    }
    match.rewarded[match.turn] = match.moveCounts[match.turn];
    match.offered = offered;
    match.phase = 'power';
    match.events.push({ type: 'offer', at, side: match.turn, powers: [...match.offered] });
  }
  return match;
}
