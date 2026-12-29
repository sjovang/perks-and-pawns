import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { latestSchemaVersion } from './db';
import { rateGame, type RatingRecord } from './rating';
import { readPowerStatistics, type StatisticsPeriod } from './power-statistics';
import { Match, blockedMoveNotice, recoverMovePieces, wasBlocked, type MatchAction, type MatchEvent, type MatchResult, type MatchSnapshot, type MatchView, type MoveEvent } from '../src/online-match';
import { INITIAL_BOARD_SIZE, PromotionRequired, type PieceType, type Promotion, type Side } from '../src/game';
import { squareName, type PowerId } from '../src/powerups';
import { REACTION_COOLDOWN_MS, REACTION_VISIBLE_MS, type Reaction, type ReactionEmoji } from '../src/reactions';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Games with two players, and seat access to finished games, expire after this much inactivity. */
export const INACTIVITY = '24 hours';
// Unfinished games keep both seat rows once joined. Finished games can lose their seats during cleanup.
const hasOpponent = `EXISTS (SELECT 1 FROM game_seats s WHERE s.game_id = g.id OFFSET 1)`;
const gameExpired = (inactivity: string) => `g.status <> 'finished' AND CASE WHEN ${hasOpponent}
  THEN g.last_activity_at < now() - ${inactivity}::interval
  ELSE g.created_at <= now() - interval '72 hours' END`;
// A host who waited longer than INACTIVITY must still be able to return once the second seat is claimed.
const seatExpired = (inactivity: string) => `s.last_seen_at < now() - ${inactivity}::interval
  AND (g.status = 'finished' OR NOT EXISTS (
    SELECT 1 FROM game_seats guest WHERE guest.game_id = g.id AND guest.side <> s.side
      AND guest.joined_at >= now() - ${inactivity}::interval
  ))`;
/** An opponent counts as connected if they polled within this window. */
const PRESENCE = '15 seconds';
/** Heartbeat writes are coalesced so the 1.5-second polling does not write on every request. */
const SEAT_HEARTBEAT = '5 seconds';
const GAME_HEARTBEAT = '60 seconds';
const LEGACY_PIECE_CACHE_SIZE = 64;
/** A game's start time as UTC ISO text with microseconds; JavaScript dates would drop the precision history cursors need. */
const startedAtText = `to_char(g.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const notFound = () => new HttpError(404, 'Game not found or expired.');
const invalidSeat = () => new HttpError(401, 'Your player session is not valid.');
const newToken = () => randomBytes(24).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest();
type EventRow = { type: string; side?: Side | null } & Record<string, unknown>;

export type MoveLogEntry = {
  side: Side; from: string | null; to: string | null;
  /** The square the mover aimed for when a hidden piece stopped them at `to`. Only the mover sees it. */
  requested?: string;
  piece?: MoveEvent['piece'];
  promotion?: Promotion; castled?: boolean;
  captureSquare?: string; capturedType?: NonNullable<MoveEvent['capture']>['type'];
};
/** A perk entry in the game log. Picks never name the card, even to the player who picked it; only plays do. */
export type PowerLogEntry = { side: Side; afterMove: number } & ({ type: 'pick' } | { type: 'play'; power: PowerId });
/** After a rated game, `rating` is the rating that game produced. */
export type SeatPlayer = { username: string; avatar: PieceType; rating: number };
type Rematch = { status: 'offered' | 'declined'; by: Side } | { status: 'accepted'; id: string };
export type PlayerView = MatchView & {
  host: boolean; joined: boolean; online: boolean; moves: MoveLogEntry[]; powerLog: PowerLogEntry[];
  opponentReaction: Reaction | null;
  players: Partial<Record<Side, SeatPlayer>>;
  /** Whether the game counts, or counted, for both players' ratings. */
  rated: boolean;
  rematch: Rematch | { status: 'available' } | null;
  /** A Discord challenge: the second seat is reserved for the challenged account, so there is no link to share. */
  challenge: boolean;
};
/** `notice` explains, to the mover only, a move that a hidden piece cut short. */
export type ConfirmedMove = Pick<MoveEvent, 'from' | 'to' | 'castled'> & { boardSize: number; notice?: string };
export type ActionResult = { ok: true; move?: ConfirmedMove };
type RematchAction = { type: 'offer-rematch' } | { type: 'respond-rematch'; accept: boolean };
export type RoomAction = MatchAction | RematchAction | { type: 'react'; emoji: ReactionEmoji };
/** Resolves the requester's signed-in account, or null when signed out. */
export type AccountLookup = () => Promise<string | null>;
/** An unfinished, unexpired game on a signed-in player's profile. */
export type ActiveGame = { id: string; side: Side; opponent: string | null; status: 'waiting' | 'active'; startedAt: string; canDiscard: boolean };
/** A finished game in a signed-in player's history. */
export type FinishedGame = { side: Side; opponent: string | null; result: MatchResult; startedAt: string };
export type PlayerRecord = { played: number; wins: number; draws: number; losses: number };
/** Keyset position in a player's history: newest first by start time, then game ID. `startedAt` keeps PostgreSQL's microseconds. */
export type HistoryCursor = { startedAt: string; id: string };
export const HISTORY_PAGE_SIZE = 25;
export const ACTIVE_GAMES_LIMIT = 50;
/**
 * GET /api/profile, including the player's current rating. The first page also carries `record` and `active` (most recently played first, at most ACTIVE_GAMES_LIMIT;
 * `moreActive` says whether some were left out). `games` holds finished games only; `next` is the opaque position of the following page.
 */
export type ProfileResponse = {
  username: string | null; avatar: PieceType; rating: number; record?: PlayerRecord; active?: ActiveGame[]; moreActive?: boolean; games: FinishedGame[]; next: string | null;
};

type HistoryEvent = Extract<MatchEvent, { type: 'setup' | 'move' | 'pick' | 'power' }>;
const historyTypes = `('setup', 'move', 'pick', 'power')`;
const pregame = (phase: MatchSnapshot['phase']) => phase === 'setup' || phase === 'ban';

function restore(snapshot: MatchSnapshot, history: HistoryEvent[]) {
  // Cards are spent when picked; games from before hands spent them when played.
  const spent = history.some(event => event.type === 'pick') ? 'pick' : 'power';
  const used = snapshot.usedPowers ?? history.flatMap(event => event.type === spent ? [event.power] : []);
  return Match.fromSnapshot(snapshot, used, history);
}

function gameLog(events: HistoryEvent[], side: Side, legacyPieces?: ReturnType<typeof recoverMovePieces>) {
  const moves: MoveLogEntry[] = [];
  const powerLog: PowerLogEntry[] = [];
  let boardSize = INITIAL_BOARD_SIZE;
  for (const event of events) {
    if (event.type === 'setup') continue;
    if (event.type === 'pick') {
      powerLog.push({ type: 'pick', side: event.side, afterMove: moves.length });
      continue;
    }
    if (event.type === 'power') {
      powerLog.push({ type: 'play', side: event.side, power: event.power, afterMove: moves.length });
      if (event.power === 'expand') boardSize += 2;
      continue;
    }
    const own = event.side === side;
    const fromVisible = own || event.opponentVisibility?.from;
    const toVisible = own || event.opponentVisibility?.to;
    const captured = event.capture && (own || event.capture.side === side) ? event.capture : null;
    const piece = event.piece ?? legacyPieces?.[moves.length] ?? (event.promoted ? 'pawn' : event.castled ? 'king' : undefined);
    moves.push({
      side: event.side,
      from: fromVisible ? squareName(boardSize, ...event.from) : null,
      to: toVisible || captured ? squareName(boardSize, ...event.to) : null,
      ...(own && wasBlocked(event) ? { requested: squareName(boardSize, ...event.requested) } : {}),
      ...(piece && (fromVisible || toVisible) ? { piece } : {}),
      ...(event.promoted && toVisible ? { promotion: event.promotion ?? 'queen' } : {}),
      ...(event.castled && (own || (event.opponentVisibility?.from && event.opponentVisibility.to)) ? { castled: true } : {}),
      // Capture feedback describes the piece taken or lost, never the hidden attacker.
      ...(captured ? { captureSquare: squareName(boardSize, ...captured.square), capturedType: captured.type } : {}),
    });
  }
  return { moves, powerLog };
}

export class GameStore {
  private readonly legacyPieceCache = new Map<string, { revision: number; pieces: ReturnType<typeof recoverMovePieces> }>();

  constructor(private readonly pool: pg.Pool) {}

  private legacyMovePieces(id: string, revision: number, snapshot: MatchSnapshot, events: HistoryEvent[]) {
    if (!events.some(event => event.type === 'move' && !event.piece)) return;
    const cached = this.legacyPieceCache.get(id);
    if (cached?.revision === revision) return cached.pieces;
    const pieces = recoverMovePieces(snapshot, events);
    if (!cached && this.legacyPieceCache.size >= LEGACY_PIECE_CACHE_SIZE) {
      const oldest = this.legacyPieceCache.keys().next();
      if (!oldest.done) this.legacyPieceCache.delete(oldest.value);
    }
    this.legacyPieceCache.set(id, { revision, pieces });
    return pieces;
  }

  async submitFeedback(message: string): Promise<void> {
    await this.pool.query('INSERT INTO feedback (id, message) VALUES ($1, $2)', [randomUUID(), message]);
  }

  powerStatistics(period: StatisticsPeriod) {
    return readPowerStatistics(this.pool, period);
  }

  async listFeedback(): Promise<{ id: string; message: string; created_at: Date }[]> {
    const result = await this.pool.query<{ id: string; message: string; created_at: Date }>(
      'SELECT id, message, created_at FROM feedback ORDER BY created_at ASC, id ASC',
    );
    return result.rows;
  }

  async discardFeedback(id: string): Promise<boolean> {
    const result = await this.pool.query('DELETE FROM feedback WHERE id = $1', [id]);
    return result.rowCount === 1;
  }

  async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  private async appendEvents(client: pg.PoolClient, gameId: string, events: EventRow[]) {
    if (!events.length) return;
    await client.query(
      `INSERT INTO game_events (game_id, seq, type, side, payload)
       SELECT $1, base.seq + t.ord, t.e->>'type', t.e->>'side', t.e
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS t(e, ord),
            (SELECT COALESCE(MAX(seq), 0) AS seq FROM game_events WHERE game_id = $1) AS base`,
      [gameId, JSON.stringify(events)],
    );
  }

  /**
   * Mirrors the game's seat owners into game_players, which keeps profile links after seat credentials are cleaned up.
   * Owners change only before the board opens; callers hold the game row lock. An account holding both seats is linked
   * once, by the host's seat.
   */
  private async syncPlayers(client: pg.PoolClient, id: string) {
    await client.query('DELETE FROM game_players WHERE game_id = $1', [id]);
    await client.query(
      `INSERT INTO game_players (game_id, side, user_id)
       SELECT DISTINCT ON (s.user_id) s.game_id, s.side, s.user_id
       FROM game_seats s JOIN game_events host ON host.game_id = s.game_id AND host.seq = 1
       WHERE s.game_id = $1 AND s.user_id IS NOT NULL
       ORDER BY s.user_id, s.side <> host.side`,
      [id],
    );
  }

  /** `userId` links the seat to a signed-in player; seats follow their player's account until the board opens. */
  async create(userId: string | null = null): Promise<{ id: string; token: string; side: Side }> {
    return this.transaction(client => this.createIn(client, userId));
  }

  /** Creates a game and its host seat inside the caller's transaction. */
  async createIn(client: pg.PoolClient, userId: string | null): Promise<{ id: string; token: string; side: Side }> {
    const id = newToken(), token = newToken();
    const side = randomInt(2) === 0 ? 'white' : 'black';
    const match = new Match();
    await client.query(
      `INSERT INTO games (id, snapshot, snapshot_version, status) VALUES ($1, $2, $3, 'active')`,
      [id, JSON.stringify(match.toSnapshot()), match.toSnapshot().version],
    );
    await client.query(`INSERT INTO game_seats (game_id, side, token_hash, user_id) VALUES ($1, $2, $3, $4)`, [id, side, digest(token), userId]);
    await this.appendEvents(client, id, [{ type: 'created', side }]);
    if (userId) await this.syncPlayers(client, id);
    return { id, token, side };
  }

  /** Claims the open seat through a shared link. Seats in a Discord challenge are reserved for the challenged accounts. */
  async join(id: string, userId: string | null = null): Promise<{ token: string; side: Side }> {
    return this.transaction(async client => {
      const reserved = await client.query('SELECT 1 FROM game_challenges WHERE game_id = $1', [id]);
      if (reserved.rowCount) throw new HttpError(403, 'This game is a direct challenge. Open the challenge from Discord and sign in with the invited account.');
      return this.joinIn(client, id, userId);
    });
  }

  /** Locks an unexpired game row and returns the host's side. */
  private async lockOpenGame(client: pg.PoolClient, id: string): Promise<{ hostSide: Side; finished: boolean }> {
    const game = await client.query<{ host_side: Side; expired: boolean; status: string }>(
      `SELECT e.side AS host_side, g.status,
              ${gameExpired('$2')} AS expired
       FROM games g JOIN game_events e ON e.game_id = g.id AND e.seq = 1 AND e.type = 'created'
       WHERE g.id = $1 FOR UPDATE OF g`,
      [id, INACTIVITY],
    );
    if (!game.rowCount || game.rows[0].expired) throw notFound();
    return { hostSide: game.rows[0].host_side, finished: game.rows[0].status === 'finished' };
  }

  /** Claims the second seat inside the caller's transaction. */
  async joinIn(client: pg.PoolClient, id: string, userId: string | null): Promise<{ token: string; side: Side }> {
    const token = newToken();
    const { hostSide, finished } = await this.lockOpenGame(client, id);
    if (finished) throw new HttpError(409, 'This game is finished.');
    const side = hostSide === 'white' ? 'black' : 'white';
    const seat = await client.query(
      `INSERT INTO game_seats (game_id, side, token_hash, user_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING side`,
      [id, side, digest(token), userId],
    );
    if (!seat.rowCount) throw new HttpError(409, 'This game already has two players.');
    if (userId) await this.syncPlayers(client, id);
    await client.query('UPDATE games SET last_activity_at = now(), updated_at = now() WHERE id = $1', [id]);
    await this.appendEvents(client, id, [{ type: 'joined', side }]);
    return { token, side };
  }

  /** Discards a private invite on behalf of its signed-in host, without needing the original browser's seat token. */
  async discard(id: string, userId: string): Promise<void> {
    await this.transaction(async client => {
      // Read ownership and the second seat after acquiring the lock, so a racing join cannot be missed.
      await client.query('SELECT 1 FROM games WHERE id = $1 FOR UPDATE', [id]);
      const { rows: [game] } = await client.query<{ joined: boolean; expired: boolean; status: string }>(
        `SELECT ${hasOpponent} AS joined, ${gameExpired('$3')} AS expired, g.status
         FROM games g
         JOIN game_events e ON e.game_id = g.id AND e.seq = 1 AND e.type = 'created'
         JOIN game_seats s ON s.game_id = g.id AND s.side = e.side
         WHERE g.id = $1 AND s.user_id = $2 AND NOT EXISTS (SELECT 1 FROM game_challenges c WHERE c.game_id = g.id)`,
        [id, userId, INACTIVITY],
      );
      if (!game || game.expired) throw notFound();
      if (game.joined || game.status === 'finished') throw new HttpError(409, 'Only games still waiting for an opponent can be discarded.');
      await client.query('DELETE FROM games WHERE id = $1', [id]);
    });
  }

  /**
   * Issues a fresh credential for a seat its verified owner already holds, for example from another browser. The
   * previous credential stops working. Before the board opens the seat is relinked to `userId`, as sign-in does.
   */
  async reissueIn(client: pg.PoolClient, id: string, side: Side, userId: string): Promise<{ token: string; side: Side }> {
    const token = newToken();
    await this.lockOpenGame(client, id);
    const updated = await client.query<{ phase: string }>(
      `UPDATE game_seats s SET token_hash = $3, last_seen_at = now(),
              user_id = CASE WHEN g.snapshot->>'phase' IN ('setup', 'ban') THEN $4 ELSE s.user_id END
       FROM games g WHERE s.game_id = $1 AND s.side = $2 AND g.id = s.game_id RETURNING g.snapshot->>'phase' AS phase`,
      [id, side, digest(token), userId],
    );
    if (!updated.rowCount) throw notFound();
    if (pregame(updated.rows[0].phase as MatchSnapshot['phase'])) await this.syncPlayers(client, id);
    return { token, side };
  }

  private async saveMatch(client: pg.PoolClient, id: string, match: Match, events: MatchEvent[], expectedRevision?: number) {
    const snapshot = match.toSnapshot();
    const finished = match.phase === 'over';
    const saved = await client.query(
      `UPDATE games SET snapshot = $2, snapshot_version = $3, revision = revision + 1, status = $4, result = $5,
              updated_at = now(), last_activity_at = now(), finished_at = CASE WHEN $4 = 'finished' THEN COALESCE(finished_at, now()) END
       WHERE id = $1 AND ($6::integer IS NULL OR revision = $6)`,
      [id, JSON.stringify(snapshot), snapshot.version, finished ? 'finished' : 'active', match.result && JSON.stringify(match.result), expectedRevision],
    );
    if (saved.rowCount) await this.appendEvents(client, id, events.map(event => ({ side: null, ...event })));
    return saved.rowCount;
  }

  private async rematch(client: pg.PoolClient, id: string, game: {
    snapshot: MatchSnapshot; host_side: Side; rematch: Rematch | null;
  }, side: Side, action: RematchAction) {
    if (game.snapshot.phase !== 'over') throw new HttpError(409, 'Finish this game before requesting a rematch.');
    const { rematch } = game;
    let next: Rematch;
    if (action.type === 'offer-rematch') {
      if (rematch) throw new HttpError(409, 'A rematch has already been requested.');
      next = { status: 'offered', by: side };
    } else {
      if (rematch?.status !== 'offered' || rematch.by === side) throw new HttpError(409, 'There is no rematch request for you.');
      if (action.accept) {
        const nextId = newToken();
        const host = game.host_side === 'white' ? 'black' : 'white';
        const match = new Match();
        const { interval, fogOfWar, initiativeEnabled, variant } = game.snapshot;
        const events = match.act(host, { type: 'setup', interval, fogOfWar, initiativeEnabled, variant }, host);
        const snapshot = match.toSnapshot();
        await client.query(
          `INSERT INTO games (id, snapshot, snapshot_version, status) VALUES ($1, $2, $3, 'active')`,
          [nextId, JSON.stringify(snapshot), snapshot.version],
        );
        // Keep each browser's seat credential, but swap colors. Neither player gets the other's credential.
        const copied = await client.query(
          `INSERT INTO game_seats (game_id, side, token_hash, user_id)
           SELECT $2, CASE side WHEN 'white' THEN 'black' ELSE 'white' END, token_hash, user_id
           FROM game_seats WHERE game_id = $1`,
          [id, nextId],
        );
        if (copied.rowCount !== 2) throw new HttpError(409, 'Your opponent’s seat has expired.');
        await this.appendEvents(client, nextId, [
          { type: 'created', side: host }, { type: 'joined', side: game.host_side }, ...events,
        ]);
        await this.syncPlayers(client, nextId);
        next = { status: 'accepted', id: nextId };
      } else {
        next = { status: 'declined', by: rematch.by };
      }
    }
    await client.query('UPDATE games SET rematch = $2 WHERE id = $1', [id, JSON.stringify(next)]);
    await client.query('UPDATE game_seats SET last_seen_at = now() WHERE game_id = $1 AND side = $2', [id, side]);
    return { ok: true } as const;
  }

  /** Ordinary polls don't lock the game. A legacy upgrade must not overwrite a racing action. */
  async view(id: string, token: string, account?: AccountLookup): Promise<PlayerView> {
    const { rows } = await this.pool.query<{
      snapshot: MatchSnapshot; revision: number; expired: boolean; side: Side | null; seat_expired: boolean | null;
      host: boolean; joined: boolean; online: boolean; history: HistoryEvent[]; user_id: string | null; challenge: boolean;
      opponent_reaction: Reaction | null;
      rematch: Rematch | null; rematch_available: boolean; rematch_accessible: boolean;
      players: (SeatPlayer & { side: Side; rated: boolean })[];
    }>(
      `SELECT g.snapshot, g.revision, g.rematch,
              g.status = 'finished' AND EXISTS (
                SELECT 1 FROM game_seats o WHERE o.game_id = g.id AND o.side <> s.side AND o.last_seen_at >= now() - $3::interval
              ) AS rematch_available,
              EXISTS (
                SELECT 1 FROM games r JOIN game_seats rs ON rs.game_id = r.id AND rs.token_hash = s.token_hash
                WHERE r.id = g.rematch->>'id' AND rs.last_seen_at >= now() - $3::interval
                  AND (r.status = 'finished' OR r.last_activity_at >= now() - $3::interval)
              ) AS rematch_accessible,
              ${gameExpired('$3')} AS expired,
              s.side, ${seatExpired('$3')} AS seat_expired, s.user_id,
              s.side = creator.side AS host,
              (g.status = 'finished' OR EXISTS (
                SELECT 1 FROM game_seats guest WHERE guest.game_id = g.id AND guest.side <> creator.side
              )) AS joined,
              EXISTS (SELECT 1 FROM game_seats o WHERE o.game_id = g.id AND o.side <> s.side AND o.last_seen_at > now() - $4::interval) AS online,
              EXISTS (SELECT 1 FROM game_challenges c WHERE c.game_id = g.id) AS challenge,
              (SELECT jsonb_build_object('emoji', o.reaction_emoji, 'sentAt', floor(extract(epoch FROM o.reaction_sent_at) * 1000))
               FROM game_seats o
               WHERE o.game_id = g.id AND o.side <> s.side AND g.status <> 'finished'
                 AND o.reaction_sent_at > now() - $5 * interval '1 millisecond') AS opponent_reaction,
              ARRAY(
                SELECT e.payload FROM game_events e
                WHERE e.game_id = g.id AND s.side IS NOT NULL AND e.type IN ${historyTypes}
                ORDER BY e.seq
              ) AS history,
              -- A rated game's history names its players even after their seat credentials expire.
              ARRAY(
                SELECT jsonb_build_object('side', place.side, 'username', u.username, 'rating', COALESCE(r.rating_after, u.rating),
                                          'avatar', u.avatar, 'rated', r.game_id IS NOT NULL)
                FROM (VALUES ('white'), ('black')) AS place(side)
                LEFT JOIN rating_history r ON r.game_id = g.id AND r.side = place.side
                LEFT JOIN game_seats p ON p.game_id = g.id AND p.side = place.side
                JOIN users u ON u.id = COALESCE(r.user_id, p.user_id) AND u.username IS NOT NULL
              ) AS players
       FROM games g JOIN game_events creator ON creator.game_id = g.id AND creator.seq = 1 AND creator.type = 'created'
       LEFT JOIN game_seats s ON s.game_id = g.id AND s.token_hash = $2
       WHERE g.id = $1`,
      [id, digest(token), INACTIVITY, PRESENCE, REACTION_VISIBLE_MS],
    );
    const row = rows[0];
    if (!row || row.expired) throw notFound();
    if (!row.side || (row.joined && row.seat_expired)) throw invalidSeat();
    if (account && pregame(row.snapshot.phase)) {
      const userId = await account();
      if (userId !== row.user_id) {
        // Lock the game before the seat, as act() and join() do, so concurrent requests cannot deadlock.
        await this.transaction(async client => {
          await client.query('SELECT 1 FROM games WHERE id = $1 FOR UPDATE', [id]);
          const moved = await client.query(
            `UPDATE game_seats s SET user_id = $3 FROM games g
             WHERE s.game_id = $1 AND s.side = $2 AND g.id = s.game_id AND g.snapshot->>'phase' IN ('setup', 'ban')`,
            [id, row.side, userId],
          );
          if (moved.rowCount) await this.syncPlayers(client, id);
        });
        return this.view(id, token);
      }
    }
    const match = restore(row.snapshot, row.history);
    if (row.snapshot.phase !== 'over' && (!row.snapshot.history || !row.snapshot.usedPowers)) {
      const saved = await this.transaction(async client => {
        const count = await this.saveMatch(client, id, match, match.takeEvents(), row.revision);
        if (count && match.phase === 'over') await this.rate(client, id, match);
        return count;
      });
      if (!saved || match.phase === 'over') return this.view(id, token);
    }
    await this.pool.query(
      `WITH game AS (
         UPDATE games SET last_activity_at = now()
         WHERE id = $1 AND status <> 'finished' AND last_activity_at < now() - $4::interval RETURNING id)
       UPDATE game_seats SET last_seen_at = now()
       WHERE game_id = COALESCE((SELECT id FROM game), $1) AND side = $2 AND last_seen_at < now() - $3::interval`,
      [id, row.side, SEAT_HEARTBEAT, GAME_HEARTBEAT],
    );
    const players: PlayerView['players'] = {};
    for (const { side, username, avatar, rating } of row.players) players[side] = { username, avatar, rating };
    const { white, black } = players;
    return {
      ...match.view(row.side),
      ...gameLog(row.history, row.side, this.legacyMovePieces(id, row.revision, row.snapshot, row.history)),
      host: row.host, joined: row.joined, online: row.online, players, challenge: row.challenge,
      opponentReaction: row.opponent_reaction,
      rated: row.snapshot.phase === 'over' ? row.players.some(player => player.rated)
        : !!white && !!black && white.username !== black.username,
      rematch: row.rematch?.status === 'accepted' ? (row.rematch_accessible ? row.rematch : null)
        : row.rematch?.status === 'declined' ? row.rematch
        : row.rematch_available ? row.rematch ?? { status: 'available' } : null,
    };
  }

  /**
   * Applies an action atomically: the game row is locked, and the snapshot and its events commit together.
   * `userId`, when sign-in is enabled, is the requester's account; it replaces the seat's link until the board opens.
   */
  async act(id: string, token: string, action: RoomAction, userId?: string | null): Promise<ActionResult> {
    return this.transaction(async client => {
      const game = await client.query<{ snapshot: MatchSnapshot; host_side: Side; expired: boolean; rematch: Rematch | null }>(
        `SELECT g.snapshot, g.rematch, e.side AS host_side,
                ${gameExpired('$2')} AS expired
         FROM games g JOIN game_events e ON e.game_id = g.id AND e.seq = 1 AND e.type = 'created'
         WHERE g.id = $1 FOR UPDATE OF g`,
        [id, INACTIVITY],
      );
      if (!game.rowCount || game.rows[0].expired) throw notFound();
      const seats = await client.query<{ side: Side; token_hash: Buffer; seat_expired: boolean }>(
        `SELECT s.side, s.token_hash, ${seatExpired('$2')} AS seat_expired
         FROM game_seats s JOIN games g ON g.id = s.game_id WHERE g.id = $1`,
        [id, INACTIVITY],
      );
      const hash = digest(token);
      const seat = seats.rows.find(item => item.token_hash.equals(hash));
      if (!seat || (seat.seat_expired && (seats.rows.length === 2 || game.rows[0].snapshot.phase === 'over'))) throw invalidSeat();
      if (action.type === 'offer-rematch' || action.type === 'respond-rematch') {
        if (!seats.rows.some(item => item.side !== seat.side && !item.seat_expired)) {
          throw new HttpError(409, 'Your opponent’s seat has expired.');
        }
        return this.rematch(client, id, game.rows[0], seat.side, action);
      }
      if (action?.type !== 'setup' && seats.rows.length !== 2) throw new HttpError(409, 'Wait for your opponent to join.');
      const { snapshot: saved } = game.rows[0];
      if (action.type === 'react') {
        if (pregame(saved.phase) || saved.phase === 'over') throw new HttpError(409, 'Reactions are only available during play.');
        const sent = await client.query(
          `UPDATE game_seats SET reaction_emoji = $3, reaction_sent_at = statement_timestamp()
           WHERE game_id = $1 AND side = $2 AND
             (reaction_sent_at IS NULL OR reaction_sent_at <= statement_timestamp() - $4 * interval '1 millisecond')`,
          [id, seat.side, action.emoji, REACTION_COOLDOWN_MS],
        );
        if (!sent.rowCount) throw new HttpError(429, 'Wait before sending another reaction.');
        return { ok: true };
      }
      if (userId !== undefined && pregame(saved.phase)) {
        const moved = await client.query('UPDATE game_seats SET user_id = $3 WHERE game_id = $1 AND side = $2 AND user_id IS DISTINCT FROM $3', [id, seat.side, userId]);
        if (moved.rowCount) await this.syncPlayers(client, id);
      }
      const history = !saved.history || !saved.usedPowers ? (await client.query<{ payload: HistoryEvent }>(
        `SELECT payload FROM game_events WHERE game_id = $1 AND type IN ${historyTypes} ORDER BY seq`,
        [id],
      )).rows.map(event => event.payload) : [];
      const match = restore(saved, history);
      const migration = match.takeEvents();
      let events: MatchEvent[];
      try {
        events = match.act(seat.side, action, game.rows[0].host_side);
      } catch (error) {
        if (error instanceof PromotionRequired) throw new HttpError(422, error.message);
        throw new HttpError(400, error instanceof Error ? error.message : 'Invalid action.');
      }
      await this.saveMatch(client, id, match, [...migration, ...events]);
      if (saved.phase !== 'over' && match.phase === 'over') await this.rate(client, id, match);
      await client.query('UPDATE game_seats SET last_seen_at = now() WHERE game_id = $1 AND side = $2', [id, seat.side]);
      const move = events.find(event => event.type === 'move' && event.side === seat.side);
      if (move?.type !== 'move') return { ok: true };
      const notice = blockedMoveNotice(match.board.length, move);
      return { ok: true, move: { from: move.from, to: move.to, ...(move.castled ? { castled: true } : {}), boardSize: match.board.length, ...(notice ? { notice } : {}) } };
    });
  }

  /**
   * Rates a finished game between two different signed-in players, in the transaction that finishes it. As in FIDE
   * regulation 5.1, a game is rated only if both players made at least one move. Player rows are locked in a fixed
   * order so concurrent finishes for the same players cannot deadlock.
   */
  private async rate(client: pg.PoolClient, id: string, match: Match) {
    if (!match.result || !match.counts.white || !match.counts.black) return;
    const seats = await client.query<{ side: Side; user_id: string }>(
      'SELECT side, user_id FROM game_seats WHERE game_id = $1 AND user_id IS NOT NULL',
      [id],
    );
    const owners = Object.fromEntries(seats.rows.map(seat => [seat.side, seat.user_id])) as Partial<Record<Side, string>>;
    if (!owners.white || !owners.black || owners.white === owners.black) return;
    const { rows } = await client.query<{ id: string; rating: number; rated_games: number; rating_peak: number }>(
      'SELECT id, rating, rated_games, rating_peak FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [[owners.white, owners.black]],
    );
    const record = (user: string): RatingRecord | undefined => {
      const row = rows.find(item => item.id === user);
      return row && { rating: row.rating, games: row.rated_games, peak: row.rating_peak };
    };
    const white = record(owners.white), black = record(owners.black);
    if (!white || !black) return;
    const changes = rateGame({ white, black }, match.result.winner);
    for (const side of ['white', 'black'] as const) {
      const change = changes[side];
      await client.query(
        'UPDATE users SET rating = $2, rating_peak = GREATEST(rating_peak, $2), rated_games = rated_games + 1 WHERE id = $1',
        [owners[side], change.after],
      );
      await client.query(
        `INSERT INTO rating_history (game_id, side, user_id, score, opponent_rating, expected_score, k_factor, rating_before, rating_after)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, side, owners[side], change.score, change.opponent, change.expected / 100, change.k, change.before, change.after],
      );
    }
  }

  /** A player's unexpired unfinished games, most recently played or opened first. */
  async activeGames(userId: string, limit = ACTIVE_GAMES_LIMIT): Promise<{ games: ActiveGame[]; more: boolean }> {
    const { rows } = await this.pool.query<{ id: string; side: Side; opponent: string | null; started_at: string; joined: boolean; challenge: boolean }>(
      `SELECT g.id, p.side, u.username AS opponent, ${startedAtText} AS started_at,
              ${hasOpponent} AS joined, EXISTS (SELECT 1 FROM game_challenges c WHERE c.game_id = g.id) AS challenge
       FROM game_players p
       JOIN games g ON g.id = p.game_id
       LEFT JOIN game_players o ON o.game_id = p.game_id AND o.side <> p.side
       LEFT JOIN users u ON u.id = o.user_id
       WHERE p.user_id = $1 AND g.status <> 'finished' AND NOT (${gameExpired('$2')})
       ORDER BY g.last_activity_at DESC, g.created_at DESC, g.id DESC
       LIMIT $3`,
      [userId, INACTIVITY, limit + 1],
    );
    return {
      games: rows.slice(0, limit).map(row => ({
        id: row.id, side: row.side, opponent: row.opponent, status: row.joined ? 'active' : 'waiting', startedAt: row.started_at,
        canDiscard: !row.joined && !row.challenge,
      })),
      more: rows.length > limit,
    };
  }

  /** One page of a player's finished games, newest first by start time. */
  async finishedGames(userId: string, before?: HistoryCursor, limit = HISTORY_PAGE_SIZE): Promise<{ games: FinishedGame[]; next: HistoryCursor | null }> {
    const { rows } = await this.pool.query<{ id: string; side: Side; result: MatchResult; opponent: string | null; started_at: string }>(
      `SELECT g.id, p.side, g.result, u.username AS opponent, ${startedAtText} AS started_at
       FROM game_players p
       JOIN games g ON g.id = p.game_id
       LEFT JOIN game_players o ON o.game_id = p.game_id AND o.side <> p.side
       LEFT JOIN users u ON u.id = o.user_id
       WHERE p.user_id = $1 AND g.status = 'finished'
         AND ($2::timestamptz IS NULL OR (g.created_at, g.id) < ($2::timestamptz, $3::text))
       ORDER BY g.created_at DESC, g.id DESC
       LIMIT $4`,
      [userId, before?.startedAt ?? null, before?.id ?? null, limit + 1],
    );
    const games = rows.slice(0, limit).map(row => ({ side: row.side, opponent: row.opponent, result: row.result, startedAt: row.started_at }));
    const last = rows[limit - 1];
    return { games, next: rows.length > limit ? { startedAt: last.started_at, id: last.id } : null };
  }

  /** Wins, draws and losses across a player's finished games. */
  async playerRecord(userId: string): Promise<PlayerRecord> {
    const { rows } = await this.pool.query<PlayerRecord>(
      `SELECT count(*)::int AS played,
              count(*) FILTER (WHERE g.result->>'winner' = p.side)::int AS wins,
              count(*) FILTER (WHERE g.result->>'winner' IS NULL)::int AS draws,
              count(*) FILTER (WHERE g.result->>'winner' <> p.side)::int AS losses
       FROM game_players p JOIN games g ON g.id = p.game_id
       WHERE p.user_id = $1 AND g.status = 'finished'`,
      [userId],
    );
    return rows[0];
  }

  /** Deletes expired unfinished games and expired finished-game seat credentials. Finished games and events are kept. */
  async cleanup(batchSize = 500): Promise<{ games: number; seats: number }> {
    let games = 0, seats = 0, count: number;
    do {
      count = await this.transaction(async client => {
        const { rows } = await client.query<{ id: string }>(
          `SELECT g.id FROM games g WHERE ${gameExpired('$1')}
           ORDER BY g.last_activity_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
          [INACTIVITY, batchSize],
        );
        if (rows.length) {
          // Recheck with a fresh snapshot in case an opponent joined while the batch was being locked.
          const removed = await client.query(
            `DELETE FROM games g WHERE g.id = ANY($1) AND ${gameExpired('$2')}`,
            [rows.map(row => row.id), INACTIVITY],
          );
          games += removed.rowCount ?? 0;
        }
        return rows.length;
      });
    } while (count === batchSize);
    do {
      count = (await this.pool.query(
        `DELETE FROM game_seats WHERE (game_id, side) IN (
           SELECT s.game_id, s.side FROM game_seats s JOIN games g ON g.id = s.game_id
           WHERE g.status = 'finished' AND s.last_seen_at < now() - $1::interval LIMIT $2)`,
        [INACTIVITY, batchSize],
      )).rowCount ?? 0;
      seats += count;
    } while (count === batchSize);
    return { games, seats };
  }

  /** Readiness: the database answers within the statement timeout and has the schema this build expects. */
  async ready(): Promise<boolean> {
    const { rows } = await this.pool.query<{ version: number | null }>('SELECT MAX(version) AS version FROM schema_migrations');
    return (rows[0]?.version ?? 0) >= latestSchemaVersion;
  }
}
