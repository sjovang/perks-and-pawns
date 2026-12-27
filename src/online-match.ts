import { applyResolvedMove, chess960BackRank, type Piece, type Variant, hiddenAttacks, hiddenAttackTargets, hiddenThreats, inCheck, initialBoard, legalMoves, moveOptions, resolveMove, visibleSquares, type Board, type Side, type Square } from './game';
import { applyPower, boardTargets, finishTurn, hasLegalMove, isPowerDue, matchPowerIds, powerOfferPool, sample, squareName, type CapturedPawn, type PowerId, type PowerState } from './powerups';

type Phase = 'setup' | 'ban' | 'choice' | 'playing' | 'over';
export type MatchResult = { winner: Side | null; reason: 'checkmate' | 'stalemate' | 'concession' | 'agreement' };
export type MoveEvent = {
  type: 'move'; side: Side; from: Square; requested: Square; to: Square;
  capture: { side: Side; type: Piece['type']; square: Square } | null; promoted: boolean;
  castled?: boolean;
  opponentVisibility?: { from: boolean; to: boolean };
};
export type MatchEvent =
  | { type: 'setup'; side: Side; interval: number; fogOfWar: boolean; variant: Variant; draft: PowerId[] }
  | { type: 'ban'; side: Side; power: PowerId }
  | { type: 'offer'; side: Side; powers: PowerId[] }
  | { type: 'power'; side: Side; power: PowerId; target?: string; message: string }
  | { type: 'draw-offer'; side: Side }
  | { type: 'draw-response'; side: Side; accept: boolean }
  | MoveEvent
  | { type: 'finished'; winner: Side | null; reason: MatchResult['reason'] };
export const SNAPSHOT_VERSION = 1;
export type MatchSnapshot = {
  version: typeof SNAPSHOT_VERSION;
  board: Board; turn: Side; phase: Phase; interval: number; variant?: Variant; captured: CapturedPawn[]; reveal: string[];
  fogOfWar?: boolean;
  banned: PowerId[]; draft: PowerId[]; offered: PowerId[];
  usedPowers?: PowerId[];
  drawOffer?: Side | null;
  counts: Record<Side, number>; rewarded: Record<Side, number>;
  notice: string; noticeSide: Side | null; lastMove: Square[]; result: MatchResult | null;
};
export type MatchAction =
  | { type: 'setup'; interval: number; fogOfWar?: boolean; variant?: Variant }
  | { type: 'ban'; id: PowerId }
  | { type: 'power'; id: PowerId; target?: string }
  | { type: 'move'; from: Square; to: Square }
  | { type: 'concede' }
  | { type: 'offer-draw' }
  | { type: 'respond-draw'; accept: boolean };

export class Match {
  board = initialBoard();
  turn: Side = 'white';
  phase: Phase = 'setup';
  interval = 6;
  fogOfWar = true;
  variant: Variant = 'standard';
  captured: CapturedPawn[] = [];
  reveal = new Set<string>();
  banned: PowerId[] = [];
  draft: PowerId[] = [];
  offered: PowerId[] = [];
  counts: Record<Side, number> = { white: 0, black: 0 };
  rewarded: Record<Side, number> = { white: 0, black: 0 };
  notice = '';
  noticeSide: Side | null = null;
  lastMove: Square[] = [];
  result: MatchResult | null = null;
  private drawOffer: Side | null = null;
  private usedPowers: PowerId[] = [];
  private events: MatchEvent[] = [];

  static fromSnapshot(snapshot: MatchSnapshot, powerHistory: readonly PowerId[] = []): Match {
    if (snapshot?.version !== SNAPSHOT_VERSION) throw new Error(`Unsupported match snapshot version: ${String(snapshot?.version)}`);
    const match = new Match();
    const copy = structuredClone(snapshot);
    Object.assign(match, {
      board: copy.board, turn: copy.turn, phase: copy.phase, interval: copy.interval, variant: copy.variant ?? 'standard', captured: copy.captured,
      fogOfWar: copy.fogOfWar ?? true,
      reveal: new Set(copy.reveal), banned: copy.banned, draft: copy.draft, offered: copy.offered,
      usedPowers: copy.usedPowers ?? [...new Set(powerHistory)],
      drawOffer: copy.drawOffer ?? null,
      counts: copy.counts, rewarded: copy.rewarded, notice: copy.notice, noticeSide: copy.noticeSide,
      lastMove: copy.lastMove, result: copy.result,
    });
    if (copy.usedPowers === undefined && match.phase === 'choice') {
      // Older snapshots can still have a pending offer that contains used cards.
      const available = match.refreshOfferPool();
      const valid = match.offered.filter(id => available.includes(id));
      match.offered = [...new Set([...valid, ...available])].slice(0, 2);
    }
    return match;
  }

  toSnapshot(): MatchSnapshot {
    return structuredClone({
      version: SNAPSHOT_VERSION, board: this.board, turn: this.turn, phase: this.phase, interval: this.interval, variant: this.variant,
      fogOfWar: this.fogOfWar,
      captured: this.captured, reveal: [...this.reveal], banned: this.banned, draft: this.draft, offered: this.offered,
      usedPowers: this.usedPowers,
      drawOffer: this.drawOffer,
      counts: this.counts, rewarded: this.rewarded, notice: this.notice, noticeSide: this.noticeSide,
      lastMove: this.lastMove, result: this.result,
    });
  }

  private powerState(): PowerState {
    return { board: this.board, captured: this.captured, reveal: this.reveal, message: '', fogOfWar: this.fogOfWar };
  }

  private refreshOfferPool(): PowerId[] {
    const { available, refreshed } = powerOfferPool(this.powerState(), this.turn, this.banned, this.usedPowers);
    if (refreshed) this.usedPowers = [];
    return available;
  }

  private finish(result: MatchResult) {
    this.phase = 'over';
    this.result = result;
    this.drawOffer = null;
    this.notice = '';
    this.noticeSide = null;
    this.events.push({ type: 'finished', ...result });
  }

  private adjudicate() {
    if (!hasLegalMove(this.board, this.turn)) {
      const checkmate = inCheck(this.board, this.turn);
      this.finish({ winner: checkmate ? (this.turn === 'white' ? 'black' : 'white') : null, reason: checkmate ? 'checkmate' : 'stalemate' });
      this.notice = checkmate ? `${this.turn === 'white' ? 'Black' : 'White'} wins by checkmate.` : 'Draw by stalemate.';
      return true;
    }
    return false;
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
    const events = this.events;
    this.events = [];
    return events;
  }

  private apply(side: Side, action: MatchAction, host: Side) {
    const variant = action?.type === 'setup' ? action.variant ?? 'standard' : null;
    if (action?.type === 'setup' && this.phase === 'setup' && side === host && [6, 8, 10].includes(action.interval) &&
        (variant === 'standard' || variant === 'chess960')) {
      this.interval = action.interval;
      this.fogOfWar = action.fogOfWar ?? true;
      this.variant = variant;
      this.board = initialBoard(variant === 'chess960' ? chess960BackRank() : undefined);
      this.draft = sample(matchPowerIds(this.fogOfWar), 5);
      this.phase = 'ban';
      this.events.push({ type: 'setup', side, interval: this.interval, fogOfWar: this.fogOfWar, variant, draft: [...this.draft] });
      return;
    }
    if (action.type === 'ban' && this.phase === 'ban' && side === (this.banned.length ? 'black' : 'white') && this.draft.includes(action.id) && !this.banned.includes(action.id)) {
      this.banned.push(action.id);
      this.events.push({ type: 'ban', side, power: action.id });
      if (this.banned.length === 2) this.phase = 'playing';
      return;
    }
    const active = this.phase === 'playing' || this.phase === 'choice';
    if (action.type === 'concede' && active) {
      this.finish({ winner: side === 'white' ? 'black' : 'white', reason: 'concession' });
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
    if (action.type === 'offer-draw' && this.phase === 'playing' && !this.drawOffer) {
      this.drawOffer = side;
      this.events.push({ type: 'draw-offer', side });
      return;
    }
    if (action.type === 'power' && this.phase === 'choice' && this.offered.includes(action.id)) {
      const result = applyPower(this.powerState(), side, action.id, action.target);
      this.usedPowers.push(action.id);
      this.board = result.board;
      this.captured = result.captured;
      this.reveal = result.reveal;
      this.notice = result.message;
      this.noticeSide = side;
      this.lastMove = [];
      this.offered = [];
      this.phase = 'playing';
      this.events.push({ type: 'power', side, power: action.id, ...(action.target === undefined ? {} : { target: String(action.target) }), message: result.message });
      this.adjudicate();
      return;
    }
    if (action.type === 'move' && this.phase === 'playing') {
      const validSquare = (square: unknown): square is Square => Array.isArray(square) && square.length === 2 && square.every(n => Number.isInteger(n) && n >= 0 && n < this.board.length);
      if (!validSquare(action.from) || !validSquare(action.to) || this.board[action.from[0]][action.from[1]]?.side !== side) throw new Error('Invalid move.');
      const destination = this.fogOfWar ? resolveMove(this.board, action.from, action.to, this.reveal) : action.to;
      if (!destination) throw new Error('Move blocked. Choose another move.');
      const opponent = side === 'white' ? 'black' : 'white';
      const [fromRow, fromCol] = action.from;
      const sawOrigin = !this.fogOfWar || (!this.board[fromRow][fromCol]?.concealed && visibleSquares(this.board, opponent).has(action.from.join(',')));
      const result = applyResolvedMove(this.board, action.from, destination);
      if (!result) throw new Error('Move is no longer legal.');
      if (result.capture?.piece.type === 'pawn' && !result.capture.piece.decoy) this.captured.push({ side: result.capture.piece.side, square: result.capture.square });
      delete result.piece.ability;
      delete result.piece.concealed;
      const promoted = result.piece.type === 'pawn' && (destination[0] === 0 || destination[0] === this.board.length - 1);
      if (promoted) this.board[destination[0]][destination[1]] = { ...result.piece, type: 'queen', upgraded: false };
      finishTurn(this.board, side);
      this.events.push({
        type: 'move', side, from: [...action.from], requested: [...action.to], to: [...result.to], promoted,
        ...(result.rook ? { castled: true } : {}),
        capture: result.capture ? { side: result.capture.piece.side, type: result.capture.piece.type, square: [...result.capture.square] } : null,
        opponentVisibility: { from: sawOrigin, to: !this.fogOfWar || visibleSquares(this.board, opponent).has(result.to.join(',')) },
      });
      this.lastMove = [action.from, result.to];
      this.notice = destination[0] !== action.to[0] || destination[1] !== action.to[1] ? `Move stopped at ${squareName(this.board.length, ...destination)}.` : '';
      this.noticeSide = side;
      this.counts[side]++;
      this.reveal.clear();
      this.turn = opponent;
      const ended = this.adjudicate();
      if (!ended && isPowerDue(this.counts[this.turn], this.interval, this.rewarded[this.turn])) {
        this.rewarded[this.turn] = this.counts[this.turn];
        this.offered = sample(this.refreshOfferPool(), 2);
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
    const board: Board = this.board.map((rank, r) => rank.map((piece, c) => {
      if (piece?.side === side) return piece;
      if (!piece || (this.fogOfWar && (!visible.has(`${r},${c}`) || (piece.concealed && !extra.has(`${r},${c}`))))) return null;
      return { side: piece.side, type: piece.type };
    }));
    const options: Record<string, Square[]> = {};
    const mustRespond = this.drawOffer !== null && this.drawOffer !== side;
    if (!mustRespond && this.phase === 'playing' && this.turn === side) {
      this.board.forEach((rank, r) => rank.forEach((piece, c) => {
        if (piece?.side !== side) return;
        const legal = legalMoves(this.board, r, c);
        if (legal.length) options[`${r},${c}`] = this.fogOfWar ? moveOptions(this.board, r, c, extra) : legal;
      }));
    }
    const targets = this.phase === 'choice' && this.turn === side
      ? Object.fromEntries(this.offered.map(id => [id, boardTargets(id, this.powerState(), side)])) : {};
    const count = this.counts[side];
    // The offer records the reward before the player chooses a perk.
    const hasChoice = this.phase === 'choice' && this.turn === side;
    const movesUntilPerk = this.phase !== 'playing' && this.phase !== 'choice' ? null
      : hasChoice || isPowerDue(count, this.interval, this.rewarded[side]) ? 0 : this.interval - count % this.interval;
    return {
      side, board, turn: this.turn, phase: this.phase, interval: this.interval, fogOfWar: this.fogOfWar, variant: this.variant,
      movesUntilPerk, result: this.result, drawOffer: this.drawOffer,
      banned: this.banned, draft: this.draft,
      offered: this.turn === side && this.phase === 'choice' ? this.offered : [],
      visible: [...visible],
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
