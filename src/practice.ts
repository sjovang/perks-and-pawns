import type { ActionResult, PlayerView } from '../server/store';
import { difficulties, type Decision, type Difficulty } from './computer';
import { INITIAL_BOARD_SIZE, other, PromotionRequired, type Side } from './game';
import { gameLog, type HistoryEvent } from './game-log';
import { Match, SNAPSHOT_VERSION, type MatchAction, type MatchSnapshot } from './online-match';
import { isPowerId } from './powerups';

export const practiceKey = 'perks-and-pawns:practice';
type Save = {
  version: 1; id: string; revision: number; side: Side; difficulty: Difficulty;
  snapshot: MatchSnapshot; events: HistoryEvent[];
};
type Slot = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function restore(raw: string): Save {
  const data: Save = JSON.parse(raw);
  if (data?.version !== 1 || data.snapshot?.version !== SNAPSHOT_VERSION ||
      typeof data.id !== 'string' || !data.id || !Number.isInteger(data.revision) || data.revision < 1 ||
      !['white', 'black'].includes(data.side) || !difficulties.includes(data.difficulty) ||
      !Array.isArray(data.events) || !['ban', 'playing', 'choice'].includes(data.snapshot?.phase)) {
    throw new Error('Invalid or unsupported practice save.');
  }
  const { board, turn, draft, banned, offered, counts } = data.snapshot;
  if (!['white', 'black'].includes(turn) || !Array.isArray(board) || board.length < INITIAL_BOARD_SIZE || board.length % 2 ||
      !board.every(rank => Array.isArray(rank) && rank.length === board.length) || ![...draft, ...banned, ...offered].every(isPowerId) ||
      data.events.filter(event => event.type === 'move').length !== counts.white + counts.black) {
    throw new Error('Incomplete practice save.');
  }
  return data;
}

export class Practice {
  private constructor(private storage: Slot, private saved: string | null, private state: Save) {}

  static create(storage: Slot, side: Side = Math.random() < 0.5 ? 'white' : 'black') {
    return new Practice(storage, storage.getItem(practiceKey), {
      version: 1, id: crypto.getRandomValues(new Uint32Array(4)).join('-'), revision: 0, side,
      difficulty: 'Medium', snapshot: new Match().toSnapshot(), events: [],
    });
  }

  static resume(storage: Slot) {
    const raw = storage.getItem(practiceKey);
    return raw === null ? null : new Practice(storage, raw, restore(raw));
  }

  get id() { return this.state.id; }
  get side() { return this.state.side; }
  get difficulty() { return this.state.difficulty; }
  get replacing() { return this.state.revision === 0 && this.saved !== null; }

  view(): PlayerView {
    const { snapshot, events, side } = this.state;
    const view = Match.fromSnapshot(snapshot).view(side);
    // Online matches let the offering side move before the response arrives.
    // Here the computer responds immediately, before enabling the next move.
    if (snapshot.drawOffer === side) view.options = {};
    return { ...view, ...gameLog(events, side), host: true, joined: true, online: true, players: {}, rated: false };
  }

  private get computerDue() {
    const { snapshot: { phase, banned, drawOffer, turn }, side } = this.state;
    if (phase === 'setup' || phase === 'over') return false;
    if (phase === 'ban') return (banned.length ? 'black' : 'white') !== side;
    return drawOffer ? drawOffer === side : turn !== side;
  }

  decision(): Decision | null {
    if (!this.computerDue) return null;
    const view = Match.fromSnapshot(this.state.snapshot).view(other(this.side));
    return { view, difficulty: this.difficulty };
  }

  async act(side: Side, action: MatchAction, difficulty = this.difficulty): Promise<ActionResult> {
    const expected = this.saved;
    const commit = (): ActionResult => {
      if (this.saved !== expected || this.storage.getItem(practiceKey) !== expected) {
        throw new Error('Practice changed in another tab. Return to the lobby to resume the latest game.');
      }
      if (action.type !== 'concede' && this.computerDue !== (side !== this.side)) throw new Error('Wait for the other player.');
      const match = Match.fromSnapshot(this.state.snapshot);
      const events = this.apply(match, side, action);
      const next: Save = {
        ...this.state, revision: this.state.revision + 1, snapshot: match.toSnapshot(),
        difficulty: action.type === 'setup' ? difficulty : this.difficulty,
        events: [...this.state.events, ...events.filter(event => event.type === 'move' || event.type === 'power')],
      };
      const raw = match.phase === 'over' ? null : JSON.stringify(next);
      if (raw === null) this.storage.removeItem(practiceKey);
      else this.storage.setItem(practiceKey, raw);
      this.saved = raw;
      this.state = next;
      const move = events.find(event => event.type === 'move');
      return move ? { ok: true, move: { from: move.from, to: move.to, castled: move.castled, boardSize: match.board.length } }
        : { ok: true };
    };
    return globalThis.navigator?.locks ? navigator.locks.request(practiceKey, async () => commit()) : commit();
  }

  private apply(match: Match, side: Side, action: MatchAction) {
    // A fogged two-step pawn attempt may stop short of promotion. Resolve
    // without a piece first, just as for a human, without probing other moves.
    if (side !== this.side && match.fogOfWar && action.type === 'move' && action.promotion &&
        action.from[1] === action.to[1] && Math.abs(action.from[0] - action.to[0]) === 2) {
      try {
        return match.act(side, { ...action, promotion: undefined }, this.side);
      } catch (error) {
        if (!(error instanceof PromotionRequired)) throw error;
      }
    }
    return match.act(side, action, this.side);
  }
}
