import { completeMove, completesPromotion, distinctMoves, inCheck, legalMoves, other, promotions,
  type Board, type MoveInput, type PieceType, type Side, type Square } from './game';
import type { MatchAction, MatchView } from './online-match';
import { attackedSquares, sample, type PowerId } from './powerups';

export const difficulties = ['Easy', 'Medium', 'Hard'] as const;
export type Difficulty = typeof difficulties[number];
export type Decision = { view: MatchView; difficulty: Difficulty };

const value: Record<PieceType, number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 0 };
const powerValue: Partial<Record<PowerId, number>> = {
  recon: 4, 'field-promotion': 4, sub: 3, royal: 2, 'bank-shot': 2, upgrade: 2, leap: 2,
};

function choosePower(view: MatchView, easy: boolean, random: () => number): MatchAction {
  const choices = (view.phase === 'ban' ? view.draft : view.offered).filter(id => !view.banned.includes(id));
  const candidates = choices.map(id => {
    const targets = [...new Map(view.targets[id]?.map(target => [target.value, target])).values()];
    const ranked = targets.map(({ square, value: target }) => {
      const [r, c] = square;
      const occupant = view.board[r][c];
      let score = 0;
      if (id === 'sub' && occupant) score = value[occupant.type] * (occupant.side === view.side ? -1 : 1);
      if (id === 'fortify' || id === 'smoke') {
        score = occupant ? value[occupant.type] / 3 : 0;
        if (view.threatened.includes(square.join())) score += 3;
      }
      if ((id === 'scout' || id === 'crossroads') && !view.visible.includes(square.join())) score++;
      return { target, score: (easy ? 0 : score) + random() };
    }).sort((a, b) => b.score - a.score);
    const score = (powerValue[id] ?? 1) + (ranked[0]?.score ?? 0);
    return { id, target: ranked[0]?.target, score: (easy ? 0 : score) + random() };
  });
  const best = candidates.sort((a, b) => b.score - a.score)[0];
  if (!best) throw new Error('No available computer card.');
  return view.phase === 'ban' ? { type: 'ban', id: best.id } : { type: 'power', id: best.id, target: best.target };
}

function gain(board: Board, { from, to, promotion }: MoveInput) {
  const piece = board[from[0]][from[1]]!;
  const victim = board[to[0]][to[1]];
  const capture = victim ? victim.side !== piece.side && !victim.decoy ? value[victim.type] : 0
    : piece.type === 'pawn' && from[1] !== to[1] ? 1 : 0;
  return capture + (promotion ? value[promotion] - 1 : 0);
}

function immediate(view: MatchView, move: MoveInput, danger: ReadonlySet<string>) {
  const { board, side } = view;
  const { from, to } = move;
  const piece = board[from[0]][from[1]]!;
  const center = (board.length - 1) / 2;
  const distance = ([r, c]: Square) => Math.abs(r - center) + Math.abs(c - center);
  let score = gain(board, move);
  if (piece.type !== 'king') score += (distance(from) - distance(to)) * 0.06;
  if (piece.type === 'pawn') {
    score += (side === 'white' ? from[0] - to[0] : to[0] - from[0]) * 0.08;
    if (Math.abs(to[1] - center) < 1) score += 0.12;
  }
  if (piece.type === 'knight' || piece.type === 'bishop') score += (distance(from) - distance(to)) * 0.05;
  if (piece.type === 'king' && board[to[0]][to[1]]?.side === side) score += 0.6;
  if (danger.has(from.join())) score += value[piece.type] * 0.2;
  if (danger.has(to.join())) score -= value[move.promotion ?? piece.type] * 0.2;
  if (view.attackTargets.includes(to.join())) score += 0.85;
  return score;
}

// Project replies on the observation only. A legal attempt can be impossible to
// simulate here (e.g. en passant or a capture through smoke).
function replyScore(view: MatchView, move: MoveInput, expired: () => boolean): number | undefined {
  const board = structuredClone(view.board);
  if (!legalMoves(board, ...move.from).some(to => to.join() === move.to.join())) return 0;
  completeMove(board, move);
  const opponent = other(view.side);
  const check = inCheck(board, opponent);
  let loss = 0, replies = 0;
  for (let r = 0; r < board.length; r++) for (let c = 0; c < board.length; c++) {
    if (board[r][c]?.side !== opponent) continue;
    if (expired()) return undefined;
    for (const reply of distinctMoves(board, [r, c])) {
      loss = Math.max(loss, gain(board, reply));
      replies++;
    }
  }
  if (!view.fogOfWar && !replies && check) return 100;
  return (check ? 0.45 : 0) - loss;
}

function chooseMove({ view, difficulty }: Decision, random: () => number): MoveInput {
  const moves: MoveInput[] = [];
  for (const [key, destinations] of Object.entries(view.options)) {
    const [r, c] = key.split(',').map(Number);
    const from: Square = [r, c];
    for (const to of destinations) {
      if (completesPromotion(view.board, from, to)) {
        for (const promotion of promotions) moves.push({ from, to, promotion });
      } else moves.push({ from, to });
    }
  }
  if (!moves.length) throw new Error('No available computer move.');
  if (difficulty === 'Easy' && random() < 0.65) return sample(moves, 1, random)[0];
  const danger = new Set(view.threatened);
  view.board.forEach((rank, r) => rank.forEach((piece, c) => {
    if (piece && piece.side !== view.side) {
      for (const target of attackedSquares(view.board, r, c)) danger.add(target.join());
    }
  }));
  const ranked = moves.map(move => ({ move, score: immediate(view, move, danger) + random() * 0.18 }))
    .sort((a, b) => b.score - a.score);
  if (difficulty !== 'Hard') return ranked[0].move;

  const deadline = performance.now() + 250;
  let budget = 1600;
  const expired = () => --budget < 0 || performance.now() >= deadline;
  let best = ranked[0].move, bestScore = -Infinity;
  for (const { move, score } of ranked) {
    if (expired()) break;
    const reply = replyScore(view, move, expired);
    if (reply === undefined) break;
    if (score + reply > bestScore) {
      bestScore = score + reply;
      best = move;
    }
  }
  return best;
}

export function decide(decision: Decision, random = Math.random): MatchAction {
  const { view, difficulty } = decision;
  if (view.drawOffer && view.drawOffer !== view.side) {
    let balance = 0;
    for (const piece of view.board.flat()) {
      if (piece && !piece.decoy) balance += value[piece.type] * (piece.side === view.side ? 1 : -1);
    }
    return { type: 'respond-draw', accept: balance <= 0 };
  }
  if (view.phase === 'ban' || view.phase === 'choice') return choosePower(view, difficulty === 'Easy', random);
  return { type: 'move', ...chooseMove(decision, random) };
}
