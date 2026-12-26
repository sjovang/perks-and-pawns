import { applyResolvedMove, hiddenAttacks, hiddenAttackTargets, hiddenThreats, inCheck, initialBoard, legalMoves, moveOptions, resolveMove, visibleSquares, type Board, type Side, type Square } from './game';
import { applyPower, boardTargets, eligiblePowers, finishTurn, hasLegalMove, isPowerDue, powers, sample, squareName, type CapturedPawn, type PowerId, type PowerState } from './powerups';

type Phase = 'setup' | 'ban' | 'choice' | 'playing' | 'over';
export type MatchAction =
  | { type: 'setup'; interval: number }
  | { type: 'ban'; id: PowerId }
  | { type: 'power'; id: PowerId; target?: string }
  | { type: 'move'; from: Square; to: Square };

export class Match {
  board = initialBoard();
  turn: Side = 'white';
  phase: Phase = 'setup';
  interval = 6;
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

  private powerState(): PowerState {
    return { board: this.board, captured: this.captured, reveal: this.reveal, message: '' };
  }

  private adjudicate() {
    if (!hasLegalMove(this.board, this.turn)) {
      this.phase = 'over';
      this.notice = inCheck(this.board, this.turn) ? `${this.turn === 'white' ? 'Black' : 'White'} wins by checkmate.` : 'Draw by stalemate.';
      this.noticeSide = null;
      return true;
    }
    return false;
  }

  act(side: Side, action: MatchAction) {
    if (action.type === 'setup' && this.phase === 'setup' && side === 'white' && [6, 8, 10].includes(action.interval)) {
      this.interval = action.interval;
      this.draft = sample(powers.map(power => power.id), 5);
      this.phase = 'ban';
      return;
    }
    if (action.type === 'ban' && this.phase === 'ban' && side === (this.banned.length ? 'black' : 'white') && this.draft.includes(action.id) && !this.banned.includes(action.id)) {
      this.banned.push(action.id);
      if (this.banned.length === 2) this.phase = 'playing';
      return;
    }
    if (side !== this.turn) throw new Error('It is not your turn.');
    if (action.type === 'power' && this.phase === 'choice' && this.offered.includes(action.id)) {
      const result = applyPower(this.powerState(), side, action.id, action.target);
      this.board = result.board;
      this.captured = result.captured;
      this.reveal = result.reveal;
      this.notice = result.message;
      this.noticeSide = side;
      this.lastMove = [];
      this.phase = 'playing';
      this.adjudicate();
      return;
    }
    if (action.type === 'move' && this.phase === 'playing') {
      const validSquare = (square: unknown): square is Square => Array.isArray(square) && square.length === 2 && square.every(n => Number.isInteger(n) && n >= 0 && n < this.board.length);
      if (!validSquare(action.from) || !validSquare(action.to) || this.board[action.from[0]][action.from[1]]?.side !== side) throw new Error('Invalid move.');
      const destination = resolveMove(this.board, action.from, action.to, this.reveal);
      if (!destination) throw new Error('Move blocked. Choose another move.');
      const result = applyResolvedMove(this.board, action.from, destination);
      if (!result) throw new Error('Move is no longer legal.');
      if (result.capture?.piece.type === 'pawn' && !result.capture.piece.decoy) this.captured.push({ side: result.capture.piece.side, square: result.capture.square });
      delete result.piece.ability;
      delete result.piece.concealed;
      if (result.piece.type === 'pawn' && (destination[0] === 0 || destination[0] === this.board.length - 1)) this.board[destination[0]][destination[1]] = { ...result.piece, type: 'queen', upgraded: false };
      this.lastMove = [action.from, destination];
      this.notice = destination[0] !== action.to[0] || destination[1] !== action.to[1] ? `Move stopped at ${squareName(this.board, ...destination)}.` : '';
      this.noticeSide = side;
      this.counts[side]++;
      finishTurn(this.board, side);
      this.reveal.clear();
      this.turn = side === 'white' ? 'black' : 'white';
      const ended = this.adjudicate();
      if (!ended && isPowerDue(this.counts[this.turn], this.interval, this.rewarded[this.turn])) {
        this.rewarded[this.turn] = this.counts[this.turn];
        this.offered = sample(eligiblePowers(this.powerState(), this.turn, this.banned), 2);
        this.phase = 'choice';
      }
      return;
    }
    throw new Error('That action is not available.');
  }

  view(side: Side) {
    const extra = this.turn === side ? this.reveal : new Set<string>();
    const visible = visibleSquares(this.board, side, extra);
    const board: Board = this.board.map((rank, r) => rank.map((piece, c) => {
      if (!piece || !visible.has(`${r},${c}`) || (piece.concealed && piece.side !== side && !extra.has(`${r},${c}`))) return null;
      return piece.side === side ? piece : { side: piece.side, type: piece.type };
    }));
    const options: Record<string, Square[]> = {};
    if (this.phase === 'playing' && this.turn === side) {
      this.board.forEach((rank, r) => rank.forEach((piece, c) => {
        if (piece?.side === side && legalMoves(this.board, r, c).length) options[`${r},${c}`] = moveOptions(this.board, r, c, extra);
      }));
    }
    const targets = this.phase === 'choice' && this.turn === side
      ? Object.fromEntries(this.offered.map(id => [id, boardTargets(id, this.powerState(), side)])) : {};
    return {
      side, board, turn: this.turn, phase: this.phase, interval: this.interval,
      banned: this.banned, draft: this.draft,
      offered: this.turn === side && this.phase === 'choice' ? this.offered : [],
      visible: [...visible], threatened: [...hiddenThreats(this.board, side, extra)],
      attacking: [...hiddenAttacks(this.board, side, extra)], attackTargets: [...hiddenAttackTargets(this.board, side, extra)],
      checked: inCheck(this.board, side), options, targets,
      notice: this.noticeSide === null || this.noticeSide === side ? this.notice : '',
      lastMove: this.lastMove.filter(square => visible.has(square.join(','))),
    };
  }
}

export type MatchView = ReturnType<Match['view']>;
