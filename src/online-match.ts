import { boardBorder, chess960BackRank, chess960BackRanks, type Piece, type Variant, hiddenAttacks, hiddenAttackTargets, hiddenThreats, inCheck, initialBoard, legalMoves, moveOptions, other, visibleSquares, type Board, type MoveInput, type Promotion, type Side, type Square } from './game';
import { applyPower, boardTargets, canPlayPower, isPowerDue, matchPowerIds, powerOfferPool, sample, squareName, type CapturedPawn, type PowerId, type PowerState } from './powerups';
import { adjudicate, canOfferDraw, playMove, positionKey, recordPower, resignation, startHistory, type DrawHistory, type Result } from './rules';
import { estimateInitiative } from './initiative';

type Phase = 'setup' | 'ban' | 'choice' | 'playing' | 'over';
export type MatchResult = Result;
export type MoveEvent = {
  type: 'move'; side: Side; from: Square; requested: Square; to: Square;
  piece?: Piece['type'];
  capture: { side: Side; type: Piece['type']; square: Square } | null; promoted: boolean;
  castled?: boolean; promotion?: Promotion;
  opponentVisibility?: { from: boolean; to: boolean };
};
/** Whether a hidden piece cut the move short of the square the player aimed for. Castling lands on its own square by rule. */
export function wasBlocked(move: Pick<MoveEvent, 'requested' | 'to' | 'castled'>): boolean {
  return !move.castled && !!move.requested && (move.requested[0] !== move.to[0] || move.requested[1] !== move.to[1]);
}

/** The mover's private explanation of a blocked move: where they aimed, where the piece stopped, and what it took there. */
export function blockedMoveNotice(boardSize: number, move: Pick<MoveEvent, 'requested' | 'to' | 'castled' | 'capture'>): string {
  if (!wasBlocked(move)) return '';
  const aimed = squareName(boardSize, ...move.requested), stopped = squareName(boardSize, ...move.to);
  return move.capture
    ? `Path to ${aimed} was blocked at ${stopped}. Captured a ${move.capture.type} there.`
    : `Path to ${aimed} was blocked. Stopped at ${stopped}.`;
}

export type MatchEvent =
  | { type: 'setup'; side: Side; interval: number; fogOfWar: boolean; initiativeEnabled?: boolean; variant: Variant; draft: PowerId[] }
  | { type: 'ban'; side: Side; power: PowerId }
  | { type: 'offer'; side: Side; powers: PowerId[] }
  | { type: 'pool-reset'; sequence: number }
  /** A card taken into a hand. It stays secret from the opponent until a later `power` event plays it. */
  | { type: 'pick'; side: Side; power: PowerId; offered: PowerId[] }
  /** A card played. Events from before hands existed also carry the `offered` pair they were chosen from. */
  | { type: 'power'; side: Side; power: PowerId; offered?: PowerId[]; target?: string; message: string }
  | { type: 'draw-offer'; side: Side }
  | { type: 'draw-response'; side: Side; accept: boolean }
  | MoveEvent
  | { type: 'finished'; winner: Side | null; reason: MatchResult['reason'] };
export const SNAPSHOT_VERSION = 1;
export type MatchSnapshot = {
  version: typeof SNAPSHOT_VERSION;
  board: Board; turn: Side; phase: Phase; interval: number; variant?: Variant; captured: CapturedPawn[]; reveal: string[];
  fogOfWar?: boolean; initiativeEnabled?: boolean;
  banned: PowerId[]; draft: PowerId[]; offered: PowerId[];
  hands?: Record<Side, PowerId[]>;
  usedPowers?: PowerId[];
  history?: DrawHistory;
  resets?: number; seenResets?: Record<Side, number>;
  drawOffer?: Side | null;
  counts: Record<Side, number>; rewarded: Record<Side, number>;
  notice: string; noticeSide: Side | null; lastMove: Square[]; result: MatchResult | null;
  captureGlimpse?: Square | null;
};
export type MatchAction =
  | { type: 'setup'; interval: number; fogOfWar?: boolean; initiativeEnabled?: boolean; variant?: Variant }
  | { type: 'ban'; id: PowerId }
  | { type: 'pick'; id: PowerId }
  | { type: 'power'; id: PowerId; target?: string }
  | ({ type: 'move' } & MoveInput)
  | { type: 'concede' }
  | { type: 'offer-draw' }
  | { type: 'respond-draw'; accept: boolean };

export class Match {
  board = initialBoard();
  turn: Side = 'white';
  phase: Phase = 'setup';
  interval = 6;
  fogOfWar = true;
  initiativeEnabled = true;
  variant: Variant = 'standard';
  captured: CapturedPawn[] = [];
  reveal = new Set<string>();
  banned: PowerId[] = [];
  draft: PowerId[] = [];
  offered: PowerId[] = [];
  /** Picked cards waiting to be played, in pick order. A card can appear twice after the pool resets. */
  hands: Record<Side, PowerId[]> = { white: [], black: [] };
  counts: Record<Side, number> = { white: 0, black: 0 };
  rewarded: Record<Side, number> = { white: 0, black: 0 };
  notice = '';
  noticeSide: Side | null = null;
  lastMove: Square[] = [];
  private captureGlimpse: Square | null = null;
  result: MatchResult | null = null;
  private drawOffer: Side | null = null;
  private usedPowers: PowerId[] = [];
  private history = startHistory(this);
  private resets = 0;
  private seenResets = { white: 0, black: 0 };
  private events: MatchEvent[] = [];

  static fromSnapshot(snapshot: MatchSnapshot, powerHistory: readonly PowerId[] = [], events: readonly MatchEvent[] = []): Match {
    if (snapshot?.version !== SNAPSHOT_VERSION) throw new Error(`Unsupported match snapshot version: ${String(snapshot?.version)}`);
    const match = new Match();
    const copy = structuredClone(snapshot);
    Object.assign(match, {
      board: copy.board, turn: copy.turn, phase: copy.phase, interval: copy.interval, variant: copy.variant ?? 'standard', captured: copy.captured,
      fogOfWar: copy.fogOfWar ?? true, initiativeEnabled: copy.initiativeEnabled ?? true,
      reveal: new Set(copy.reveal), banned: copy.banned, draft: copy.draft, offered: copy.offered,
      hands: copy.hands ?? { white: [], black: [] },
      usedPowers: copy.usedPowers ?? [...new Set(powerHistory)],
      resets: copy.resets ?? 0, seenResets: copy.seenResets ?? { white: 0, black: 0 },
      drawOffer: copy.drawOffer && canOfferDraw(copy.counts[copy.drawOffer], copy.rewarded[copy.drawOffer], copy.interval)
        ? copy.drawOffer : null,
      counts: copy.counts, rewarded: copy.rewarded, notice: copy.notice, noticeSide: copy.noticeSide,
      lastMove: copy.lastMove, result: copy.result, captureGlimpse: copy.captureGlimpse ?? null,
    });
    match.history = copy.history ?? recoverHistory(copy, events);
    if (!copy.history && (match.phase === 'choice' || match.phase === 'playing') && !powerAlreadyPlayed(copy)) {
      const ending = adjudicate(match, match.history);
      if (ending) match.finish(ending);
    }
    if ((!copy.history || !copy.usedPowers) && match.phase === 'choice') {
      // Repair old offers identically on read and write, without drawing again on each poll.
      match.deal(match.offered);
    }
    return match;
  }

  toSnapshot(): MatchSnapshot {
    return structuredClone({
      version: SNAPSHOT_VERSION, board: this.board, turn: this.turn, phase: this.phase, interval: this.interval, variant: this.variant,
      fogOfWar: this.fogOfWar, initiativeEnabled: this.initiativeEnabled,
      captured: this.captured, reveal: [...this.reveal], banned: this.banned, draft: this.draft, offered: this.offered,
      hands: this.hands,
      usedPowers: this.usedPowers,
      history: this.history, resets: this.resets, seenResets: this.seenResets,
      drawOffer: this.drawOffer,
      counts: this.counts, rewarded: this.rewarded, notice: this.notice, noticeSide: this.noticeSide,
      lastMove: this.lastMove, result: this.result, captureGlimpse: this.captureGlimpse,
    });
  }

  private powerState(): PowerState {
    return { board: this.board, captured: this.captured, reveal: this.reveal, message: '', fogOfWar: this.fogOfWar };
  }

  private deal(pending?: PowerId[]) {
    const { offered, refreshed } = powerOfferPool(this.powerState(), this.turn, this.banned, this.usedPowers, Math.random, pending);
    if (refreshed) {
      this.usedPowers = [];
      this.resets++;
      this.events.push({ type: 'pool-reset', sequence: this.resets });
    }
    this.offered = offered;
  }

  private finish(result: MatchResult) {
    this.phase = 'over';
    this.result = result;
    this.drawOffer = null;
    this.offered = [];
    this.notice = '';
    this.noticeSide = null;
    this.events.push({ type: 'finished', ...result });
  }

  private mayOffer(side: Side) {
    return this.phase === 'playing' && this.turn === side && !this.drawOffer &&
      canOfferDraw(this.counts[side], this.rewarded[side], this.interval);
  }

  takeEvents(): MatchEvent[] {
    const events = this.events;
    this.events = [];
    return events;
  }

  /** Applies an action and returns the events it produced. Throws without changing state when rejected. */
  act(side: Side, action: MatchAction, host: Side = 'white'): MatchEvent[] {
    const before = this.toSnapshot();
    this.events = [];
    try {
      this.apply(side, action, host);
    } catch (error) {
      Object.assign(this, Match.fromSnapshot(before));
      this.events = [];
      throw error;
    }
    return this.takeEvents();
  }

  private apply(side: Side, action: MatchAction, host: Side) {
    const variant = action?.type === 'setup' ? action.variant ?? 'standard' : null;
    if (action?.type === 'setup' && this.phase === 'setup' && side === host && [4, 6, 8].includes(action.interval) &&
        (action.initiativeEnabled === undefined || typeof action.initiativeEnabled === 'boolean') &&
        (variant === 'standard' || variant === 'chess960')) {
      this.interval = action.interval;
      this.fogOfWar = action.fogOfWar ?? true;
      this.initiativeEnabled = action.initiativeEnabled ?? true;
      this.variant = variant;
      this.board = initialBoard(variant === 'chess960' ? chess960BackRank() : undefined);
      this.draft = sample(matchPowerIds(this.fogOfWar), 5);
      this.phase = 'ban';
      this.events.push({ type: 'setup', side, interval: this.interval, fogOfWar: this.fogOfWar, initiativeEnabled: this.initiativeEnabled, variant, draft: [...this.draft] });
      return;
    }
    if (action.type === 'ban' && this.phase === 'ban' && side === (this.banned.length ? 'black' : 'white') && this.draft.includes(action.id) && !this.banned.includes(action.id)) {
      this.banned.push(action.id);
      this.events.push({ type: 'ban', side, power: action.id });
      if (this.banned.length === 2) {
        this.phase = 'playing';
        this.history = startHistory(this);
      }
      return;
    }
    const active = this.phase === 'playing' || this.phase === 'choice';
    if (action.type === 'concede' && active) {
      this.finish(resignation(this, side, 'concession'));
      return;
    }
    if (action.type === 'respond-draw') {
      if (!active || !this.drawOffer || this.drawOffer === side) throw new Error('There is no draw offer for you.');
      this.drawOffer = null;
      this.events.push({ type: 'draw-response', side, accept: action.accept });
      if (action.accept) this.finish({ winner: null, reason: 'agreement' });
      return;
    }
    if (this.drawOffer && this.drawOffer !== side) throw new Error('Respond to the draw offer first.');
    if (side !== this.turn) throw new Error('It is not your turn.');
    if (action.type === 'offer-draw' && this.mayOffer(side)) {
      this.drawOffer = side;
      this.events.push({ type: 'draw-offer', side });
      return;
    }
    if (action.type === 'pick' && this.phase === 'choice' && this.offered.includes(action.id) && !this.banned.includes(action.id)) {
      // Picking spends the card from the shared pool; playing it later only changes the board.
      this.seenResets[side] = this.resets;
      this.usedPowers.push(action.id);
      this.hands[side].push(action.id);
      this.events.push({ type: 'pick', side, power: action.id, offered: [...this.offered] });
      this.offered = [];
      this.phase = 'playing';
      return;
    }
    if (action.type === 'power' && this.phase === 'playing' && this.hands[side].includes(action.id)) {
      const result = applyPower(this.powerState(), side, action.id, action.target);
      recordPower(this.history, action.id);
      this.hands[side].splice(this.hands[side].indexOf(action.id), 1);
      this.board = result.board;
      this.captured = result.captured;
      this.reveal = result.reveal;
      // Keep earlier private results from this turn, such as a Radar count, when another card follows.
      this.notice = this.noticeSide === side && this.notice ? `${this.notice} ${result.message}` : result.message;
      this.noticeSide = side;
      this.lastMove = [];
      if (action.id === 'expand' && this.captureGlimpse) {
        const [row, col] = this.captureGlimpse;
        this.captureGlimpse = [row + 1, col + 1];
      }
      this.events.push({ type: 'power', side, power: action.id, ...(action.target === undefined ? {} : { target: String(action.target) }), message: result.message });
      return;
    }
    if (action.type === 'move' && this.phase === 'playing') {
      const opponent = other(side);
      const [fromRow, fromCol] = action.from;
      const sawOrigin = !this.fogOfWar || (!this.board[fromRow]?.[fromCol]?.concealed && visibleSquares(this.board, opponent).has(action.from.join(',')));
      const { move: result } = playMove(this, this.history, action, this.fogOfWar ? this.reveal : undefined);
      const sawDestination = !this.fogOfWar || visibleSquares(this.board, opponent).has(result.to.join(','));
      this.captureGlimpse = result.capture && !sawDestination ? result.to : null;
      const event: MoveEvent = {
        type: 'move', side, from: [...action.from], requested: [...action.to], to: [...result.to], piece: result.piece.type, promoted: !!action.promotion,
        ...(action.promotion ? { promotion: action.promotion } : {}),
        ...(result.rook ? { castled: true } : {}),
        capture: result.capture ? { side: result.capture.piece.side, type: result.capture.piece.type, square: [...result.capture.square] } : null,
        opponentVisibility: { from: sawOrigin, to: sawDestination },
      };
      this.events.push(event);
      this.lastMove = [action.from, result.to];
      this.notice = blockedMoveNotice(this.board.length, event);
      this.noticeSide = side;
      this.counts[side]++;
      this.reveal.clear();
      const ending = adjudicate(this, this.history);
      if (ending) this.finish(ending);
      else if (isPowerDue(this.counts[this.turn], this.interval, this.rewarded[this.turn])) {
        this.rewarded[this.turn] = this.counts[this.turn];
        this.deal();
        this.phase = 'choice';
        this.events.push({ type: 'offer', side: this.turn, powers: [...this.offered] });
      }
      return;
    }
    throw new Error('That action is not available.');
  }

  view(side: Side) {
    const extra = this.turn === side ? this.reveal : new Set<string>();
    const visible = this.fogOfWar ? visibleSquares(this.board, side, extra)
      : new Set(this.board.flatMap((rank, r) => rank.map((_, c) => `${r},${c}`)));
    const captureGlimpse = this.fogOfWar && this.turn === side && this.captureGlimpse && !visible.has(this.captureGlimpse.join(','))
      ? this.captureGlimpse.join(',') : null;
    const board: Board = this.board.map((rank, r) => rank.map((piece, c) => {
      if (piece?.side === side) return piece;
      const key = `${r},${c}`;
      if (!piece || (this.fogOfWar && !visible.has(key) && key !== captureGlimpse) ||
          (this.fogOfWar && piece.concealed && !extra.has(key))) return null;
      return { side: piece.side, type: piece.type };
    }));
    const options: Record<string, Square[]> = {};
    const mustRespond = this.drawOffer !== null && this.drawOffer !== side;
    const mayPlay = !mustRespond && this.phase === 'playing' && this.turn === side;
    if (mayPlay) {
      this.board.forEach((rank, r) => rank.forEach((piece, c) => {
        if (piece?.side !== side) return;
        const legal = legalMoves(this.board, r, c);
        if (legal.length) options[`${r},${c}`] = this.fogOfWar ? moveOptions(this.board, r, c, extra) : legal;
      }));
    }
    const hand = this.hands[side];
    // Only cards that can be played right now get an entry; untargeted cards get an empty list.
    const targets = mayPlay
      ? Object.fromEntries([...new Set(hand)].filter(id => canPlayPower(this.powerState(), side, id))
        .map(id => [id, boardTargets(id, this.powerState(), side)]))
      : {};
    const count = this.counts[side];
    // The offer records the reward before the player chooses a perk.
    const hasChoice = this.phase === 'choice' && this.turn === side;
    const movesUntilPerk = this.phase !== 'playing' && this.phase !== 'choice' ? null
      : hasChoice || isPowerDue(count, this.interval, this.rewarded[side]) ? 0 : this.interval - count % this.interval;
    return {
      side, board, turn: this.turn, phase: this.phase, interval: this.interval, fogOfWar: this.fogOfWar, initiativeEnabled: this.initiativeEnabled, variant: this.variant,
      initiative: this.initiativeEnabled && (this.phase === 'playing' || this.phase === 'choice') ? estimateInitiative(this.board) : null,
      movesUntilPerk, result: this.result, drawOffer: this.drawOffer,
      canOfferDraw: this.mayOffer(side), trackingFrom: this.history.trackingFrom,
      pendingResets: this.resets - this.seenResets[side],
      banned: this.banned, draft: this.draft,
      offered: this.turn === side && this.phase === 'choice' ? this.offered : [],
      hand: [...hand], opponentHandSize: this.hands[other(side)].length,
      visible: [...visible], captureGlimpse,
      threatened: this.fogOfWar ? [...hiddenThreats(this.board, side, extra)] : [],
      attacking: this.fogOfWar ? [...hiddenAttacks(this.board, side, extra)] : [],
      attackTargets: this.fogOfWar ? [...hiddenAttackTargets(this.board, side, extra)] : [],
      checked: inCheck(this.board, side), options, targets,
      notice: this.noticeSide === null || this.noticeSide === side ? this.notice : '',
      lastMove: this.lastMove.filter(square => visible.has(square.join(','))),
    };
  }
}

export type MatchView = ReturnType<Match['view']>;

function powerAlreadyPlayed({ phase, rewarded, counts, turn }: MatchSnapshot): boolean {
  return phase === 'playing' && rewarded[turn] > 0 && rewarded[turn] === counts[turn];
}

function replayHistory(snapshot: MatchSnapshot, events: readonly MatchEvent[], board: Board, finalPosition: string, tryingBackRank = false) {
  const position = { board, turn: 'white' as Side, captured: [] as CapturedPawn[], banned: snapshot.banned };
  const history = startHistory(position);
  const counts = { white: 0, black: 0 };
  const powers = { white: 0, black: 0 };
  const pieces: Piece['type'][] = [];
  try {
    for (const event of events) {
      if (event.type !== 'power' && event.type !== 'move') continue;
      if (event.side !== position.turn) throw new Error('Incomplete turn history.');
      if (event.type === 'power') {
        const state = applyPower({ ...position, reveal: new Set(), message: '', fogOfWar: snapshot.fogOfWar }, event.side, event.power, event.target);
        position.board = state.board;
        position.captured = state.captured;
        recordPower(history, event.power);
        powers[event.side]++;
      } else {
        const { move } = playMove(position, history, {
          from: event.from, to: event.castled ? event.requested : event.to,
          promotion: event.promotion ?? (event.promoted ? 'queen' : undefined),
        });
        if (move.to.join() !== event.to.join() || (event.piece && event.piece !== move.piece.type) ||
            (event.castled && !move.rook) || (event.capture !== undefined && (
              event.capture?.type !== move.capture?.piece.type || event.capture?.side !== move.capture?.piece.side ||
              event.capture?.square.join() !== move.capture?.square.join()))) {
          throw new Error('Inconsistent move history.');
        }
        pieces.push(move.piece.type);
        counts[event.side]++;
      }
    }
    if (positionKey(position) === finalPosition && counts.white === snapshot.counts.white && counts.black === snapshot.counts.black) {
      return { history, powers, pieces };
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (!tryingBackRank) console.warn('Legacy game history could not be replayed.', error.name);
  }
}

function hasCompleteHistory(snapshot: MatchSnapshot, events: readonly MatchEvent[]) {
  const setup = events.find(event => event.type === 'setup');
  return !!setup && (setup.variant ?? 'standard') === (snapshot.variant ?? 'standard') &&
    events.filter(event => event.type === 'move').length === snapshot.counts.white + snapshot.counts.black;
}

export function recoverMovePieces(snapshot: MatchSnapshot, events: readonly MatchEvent[]) {
  if (!hasCompleteHistory(snapshot, events)) return;
  const finalPosition = positionKey(snapshot);
  if (snapshot.variant !== 'chess960') return replayHistory(snapshot, events, initialBoard(), finalPosition)?.pieces;

  // Old setup events didn't store the random rank. Castling rights identify original pieces
  // that never moved; any remaining compatible starts must agree before we label a move.
  const border = boardBorder(snapshot.board.length);
  const fixed: [number, Piece['type']][] = [];
  for (const row of [border, snapshot.board.length - 1 - border]) {
    snapshot.board[row].slice(border, snapshot.board.length - border).forEach((piece, file) => {
      if (piece?.castleEligible) fixed.push([file, piece.type]);
    });
  }
  let consensus: (Piece['type'] | undefined)[] | undefined;
  for (const rank of chess960BackRanks()) {
    if (fixed.some(([file, type]) => rank[file] !== type)) continue;
    const replay = replayHistory(snapshot, events, initialBoard(rank), finalPosition, true);
    if (!replay) continue;
    if (!consensus) consensus = replay.pieces;
    else for (let i = 0; i < consensus.length; i++) {
      if (consensus[i] !== replay.pieces[i]) consensus[i] = undefined;
    }
  }
  if (!consensus) console.warn('Legacy Fischer Random history did not match any starting rank.');
  return consensus;
}

function recoverHistory(snapshot: MatchSnapshot, events: readonly MatchEvent[]): DrawHistory {
  const ply = snapshot.counts.white + snapshot.counts.black;
  const start = startHistory(snapshot);
  if ((snapshot.phase === 'playing' || snapshot.phase === 'choice') && ply && snapshot.variant !== 'chess960' && hasCompleteHistory(snapshot, events)) {
    const replay = replayHistory(snapshot, events, initialBoard(), start.last);
    if (replay && (['white', 'black'] as const).every(side =>
      replay.powers[side] + Number(snapshot.phase === 'choice' && side === snapshot.turn)
        === snapshot.rewarded[side] / snapshot.interval)) return replay.history;
  }
  if (snapshot.phase !== 'playing' && snapshot.phase !== 'choice' || !ply) return start;
  start.trackingFrom = ply;
  if (powerAlreadyPlayed(snapshot)) {
    // The first trustworthy position and quiet clock start after this turn's regular move.
    start.positions = {};
    start.resetPending = true;
    start.trackingFrom++;
  }
  return start;
}
