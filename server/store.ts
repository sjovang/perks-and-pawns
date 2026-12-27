import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { latestSchemaVersion } from './db';
import { Match, type MatchAction, type MatchEvent, type MatchResult, type MatchSnapshot, type MatchView, type MoveEvent } from '../src/online-match';
import { INITIAL_BOARD_SIZE, PromotionRequired, type Promotion, type Side } from '../src/game';
import { squareName, type PowerId } from '../src/powerups';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Unfinished games, and seat access to finished games, expire after this much inactivity. */
export const INACTIVITY = '24 hours';
/** An opponent counts as connected if they polled within this window. */
const PRESENCE = '15 seconds';
/** Heartbeat writes are coalesced so the 1.5-second polling does not write on every request. */
const SEAT_HEARTBEAT = '5 seconds';
const GAME_HEARTBEAT = '60 seconds';
/** A game's start time as UTC ISO text with microseconds; JavaScript dates would drop the precision history cursors need. */
const startedAtText = `to_char(g.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const notFound = () => new HttpError(404, 'Game not found or expired.');
const invalidSeat = () => new HttpError(401, 'Your player session is not valid.');
const newToken = () => randomBytes(24).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest();
type EventRow = { type: string; side?: Side | null } & Record<string, unknown>;

export type MoveLogEntry = {
  side: Side; from: string | null; to: string | null;
  promotion?: Promotion; castled?: boolean;
  captureSquare?: string; capturedType?: NonNullable<MoveEvent['capture']>['type'];
};
export type PowerLogEntry = { side: Side; power: PowerId; afterMove: number };
export type PlayerView = MatchView & { host: boolean; joined: boolean; online: boolean; moves: MoveLogEntry[]; powerUses: PowerLogEntry[] };
export type ConfirmedMove = Pick<MoveEvent, 'from' | 'to' | 'castled'> & { boardSize: number };
export type ActionResult = { ok: true; move?: ConfirmedMove };
/** An unfinished game on a signed-in player's profile. It stays listed until it finishes or expires after INACTIVITY. */
export type ActiveGame = { id: string; side: Side; opponent: string | null; status: 'waiting' | 'active'; startedAt: string };
/** A finished game in a signed-in player's history. */
export type FinishedGame = { side: Side; opponent: string | null; result: MatchResult; startedAt: string };
export type PlayerRecord = { played: number; wins: number; draws: number; losses: number };
/** Keyset position in a player's history: newest first by start time, then game ID. `startedAt` keeps PostgreSQL's microseconds. */
export type HistoryCursor = { startedAt: string; id: string };
export const HISTORY_PAGE_SIZE = 25;
export const ACTIVE_GAMES_LIMIT = 50;
/**
 * GET /api/profile. The first page also carries `record` and `active` (most recently played first, at most ACTIVE_GAMES_LIMIT;
 * `moreActive` says whether some were left out). `games` holds finished games only; `next` is the opaque position of the following page.
 */
export type ProfileResponse = {
  username: string | null; record?: PlayerRecord; active?: ActiveGame[]; moreActive?: boolean; games: FinishedGame[]; next: string | null;
};

type HistoryEvent = Extract<MatchEvent, { type: 'setup' | 'move' | 'power' }>;

function restore(snapshot: MatchSnapshot, history: HistoryEvent[]) {
  const used = snapshot.usedPowers ?? history.flatMap(event => event.type === 'power' ? [event.power] : []);
  return Match.fromSnapshot(snapshot, used, history);
}

function gameLog(events: HistoryEvent[], side: Side) {
  const moves: MoveLogEntry[] = [];
  const powerUses: PowerLogEntry[] = [];
  let boardSize = INITIAL_BOARD_SIZE;
  for (const event of events) {
    if (event.type === 'setup') continue;
    if (event.type === 'power') {
      powerUses.push({ side: event.side, power: event.power, afterMove: moves.length });
      if (event.power === 'expand') boardSize += 2;
      continue;
    }
    const own = event.side === side;
    moves.push({
      side: event.side,
      from: own || event.opponentVisibility?.from ? squareName(boardSize, ...event.from) : null,
      to: own || event.opponentVisibility?.to ? squareName(boardSize, ...event.to) : null,
      ...(event.promoted && (own || event.opponentVisibility?.to) ? { promotion: event.promotion ?? 'queen' } : {}),
      ...(event.castled && (own || (event.opponentVisibility?.from && event.opponentVisibility.to)) ? { castled: true } : {}),
      // Capture feedback describes the piece taken or lost, never the hidden attacker.
      ...(event.capture && (own || event.capture.side === side)
        ? { captureSquare: squareName(boardSize, ...event.capture.square), capturedType: event.capture.type } : {}),
    });
  }
  return { moves, powerUses };
}

export class GameStore {
  constructor(private readonly pool: pg.Pool) {}

  async submitFeedback(message: string): Promise<void> {
    await this.pool.query('INSERT INTO feedback (id, message) VALUES ($1, $2)', [randomUUID(), message]);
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

  private async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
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

  /** Creates a game with the host's seat. A signed-in host's account is linked to that seat for their game history. */
  async create(userId?: string): Promise<{ id: string; token: string; side: Side }> {
    const id = newToken(), token = newToken();
    const side = randomInt(2) === 0 ? 'white' : 'black';
    const match = new Match();
    await this.transaction(async client => {
      await client.query(
        `INSERT INTO games (id, snapshot, snapshot_version, status) VALUES ($1, $2, $3, 'active')`,
        [id, JSON.stringify(match.toSnapshot()), match.toSnapshot().version],
      );
      await client.query(`INSERT INTO game_seats (game_id, side, token_hash) VALUES ($1, $2, $3)`, [id, side, digest(token)]);
      if (userId) await client.query('INSERT INTO game_players (game_id, side, user_id) VALUES ($1, $2, $3)', [id, side, userId]);
      await this.appendEvents(client, id, [{ type: 'created', side }]);
    });
    return { id, token, side };
  }

  /** Claims the second seat. A signed-in guest is linked to it unless their account already holds the other seat. */
  async join(id: string, userId?: string): Promise<{ token: string; side: Side }> {
    const token = newToken();
    return this.transaction(async client => {
      const game = await client.query<{ host_side: Side; expired: boolean; status: string }>(
        `SELECT e.side AS host_side, g.status,
                g.status <> 'finished' AND g.last_activity_at < now() - $2::interval AS expired
         FROM games g JOIN game_events e ON e.game_id = g.id AND e.seq = 1 AND e.type = 'created'
         WHERE g.id = $1 FOR UPDATE OF g`,
        [id, INACTIVITY],
      );
      if (!game.rowCount || game.rows[0].expired) throw notFound();
      if (game.rows[0].status === 'finished') throw new HttpError(409, 'This game is finished.');
      const side = game.rows[0].host_side === 'white' ? 'black' : 'white';
      const seat = await client.query(
        `INSERT INTO game_seats (game_id, side, token_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING side`,
        [id, side, digest(token)],
      );
      if (!seat.rowCount) throw new HttpError(409, 'This game already has two players.');
      if (userId) {
        await client.query('INSERT INTO game_players (game_id, side, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, side, userId]);
      }
      await client.query('UPDATE games SET last_activity_at = now(), updated_at = now() WHERE id = $1', [id]);
      await this.appendEvents(client, id, [{ type: 'joined', side }]);
      return { token, side };
    });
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

  /** Ordinary polls don't lock the game. A legacy upgrade must not overwrite a racing action. */
  async view(id: string, token: string): Promise<PlayerView> {
    const { rows } = await this.pool.query<{
      snapshot: MatchSnapshot; revision: number; expired: boolean; side: Side | null; seat_expired: boolean | null;
      host: boolean; joined: boolean; online: boolean; history: HistoryEvent[];
    }>(
      `SELECT g.snapshot, g.revision,
              g.status <> 'finished' AND g.last_activity_at < now() - $3::interval AS expired,
              s.side, s.last_seen_at < now() - $3::interval AS seat_expired,
              s.side = creator.side AS host,
              (g.status = 'finished' OR EXISTS (
                SELECT 1 FROM game_seats guest WHERE guest.game_id = g.id AND guest.side <> creator.side
              )) AS joined,
              EXISTS (SELECT 1 FROM game_seats o WHERE o.game_id = g.id AND o.side <> s.side AND o.last_seen_at > now() - $4::interval) AS online,
              ARRAY(
                SELECT e.payload FROM game_events e
                WHERE e.game_id = g.id AND s.last_seen_at >= now() - $3::interval
                  AND (g.status = 'finished' OR g.last_activity_at >= now() - $3::interval)
                  AND e.type IN ('setup', 'move', 'power')
                ORDER BY e.seq
              ) AS history
       FROM games g JOIN game_events creator ON creator.game_id = g.id AND creator.seq = 1 AND creator.type = 'created'
       LEFT JOIN game_seats s ON s.game_id = g.id AND s.token_hash = $2
       WHERE g.id = $1`,
      [id, digest(token), INACTIVITY, PRESENCE],
    );
    const row = rows[0];
    if (!row || row.expired) throw notFound();
    if (!row.side || row.seat_expired) throw invalidSeat();
    const match = restore(row.snapshot, row.history);
    if (row.snapshot.phase !== 'over' && (!row.snapshot.history || !row.snapshot.usedPowers)) {
      const saved = await this.transaction(client => this.saveMatch(client, id, match, match.takeEvents(), row.revision));
      if (!saved) return this.view(id, token);
    }
    await this.pool.query(
      `WITH seat AS (
         UPDATE game_seats SET last_seen_at = now()
         WHERE game_id = $1 AND side = $2 AND last_seen_at < now() - $3::interval RETURNING 1)
       UPDATE games SET last_activity_at = now()
       WHERE id = $1 AND status <> 'finished' AND last_activity_at < now() - $4::interval`,
      [id, row.side, SEAT_HEARTBEAT, GAME_HEARTBEAT],
    );
    return {
      ...match.view(row.side),
      ...gameLog(row.history, row.side),
      host: row.host, joined: row.joined, online: row.online,
    };
  }

  /** Applies an action atomically: the game row is locked, and the snapshot and its events commit together. */
  async act(id: string, token: string, action: MatchAction): Promise<ActionResult> {
    return this.transaction(async client => {
      const game = await client.query<{ snapshot: MatchSnapshot; host_side: Side; expired: boolean }>(
        `SELECT g.snapshot, e.side AS host_side,
                g.status <> 'finished' AND g.last_activity_at < now() - $2::interval AS expired
         FROM games g JOIN game_events e ON e.game_id = g.id AND e.seq = 1 AND e.type = 'created'
         WHERE g.id = $1 FOR UPDATE OF g`,
        [id, INACTIVITY],
      );
      if (!game.rowCount || game.rows[0].expired) throw notFound();
      const seats = await client.query<{ side: Side; token_hash: Buffer; seat_expired: boolean }>(
        'SELECT side, token_hash, last_seen_at < now() - $2::interval AS seat_expired FROM game_seats WHERE game_id = $1',
        [id, INACTIVITY],
      );
      const hash = digest(token);
      const seat = seats.rows.find(item => item.token_hash.equals(hash));
      if (!seat || seat.seat_expired) throw invalidSeat();
      if (action?.type !== 'setup' && seats.rows.length !== 2) throw new HttpError(409, 'Wait for your opponent to join.');
      const { snapshot: saved } = game.rows[0];
      const history = !saved.history || !saved.usedPowers ? (await client.query<{ payload: HistoryEvent }>(
        `SELECT payload FROM game_events WHERE game_id = $1 AND type IN ('setup', 'move', 'power') ORDER BY seq`,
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
      await client.query('UPDATE game_seats SET last_seen_at = now() WHERE game_id = $1 AND side = $2', [id, seat.side]);
      const move = events.find(event => event.type === 'move' && event.side === seat.side);
      return move?.type === 'move' ? { ok: true, move: { from: move.from, to: move.to, ...(move.castled ? { castled: true } : {}), boardSize: match.board.length } } : { ok: true };
    });
  }

  /** A player's unfinished games, most recently played or opened first. Games past INACTIVITY are left out: they can't be continued and cleanup deletes them. */
  async activeGames(userId: string, limit = ACTIVE_GAMES_LIMIT): Promise<{ games: ActiveGame[]; more: boolean }> {
    const { rows } = await this.pool.query<{ id: string; side: Side; opponent: string | null; started_at: string; joined: boolean }>(
      `SELECT g.id, p.side, u.username AS opponent, ${startedAtText} AS started_at,
              EXISTS (SELECT 1 FROM game_seats s WHERE s.game_id = g.id AND s.side <> p.side) AS joined
       FROM game_players p
       JOIN games g ON g.id = p.game_id
       LEFT JOIN game_players o ON o.game_id = p.game_id AND o.side <> p.side
       LEFT JOIN users u ON u.id = o.user_id
       WHERE p.user_id = $1 AND g.status <> 'finished' AND g.last_activity_at >= now() - $2::interval
       ORDER BY g.last_activity_at DESC, g.created_at DESC, g.id DESC
       LIMIT $3`,
      [userId, INACTIVITY, limit + 1],
    );
    return {
      games: rows.slice(0, limit).map(row => ({
        id: row.id, side: row.side, opponent: row.opponent, status: row.joined ? 'active' : 'waiting', startedAt: row.started_at,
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

  /** Deletes unfinished games and finished-game seat credentials that have been inactive past INACTIVITY. Finished games and events are kept. */
  async cleanup(batchSize = 500): Promise<{ games: number; seats: number }> {
    let games = 0, seats = 0, count: number;
    do {
      count = (await this.pool.query(
        `DELETE FROM games WHERE id IN (
           SELECT id FROM games WHERE status <> 'finished' AND last_activity_at < now() - $1::interval
           ORDER BY last_activity_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,
        [INACTIVITY, batchSize],
      )).rowCount ?? 0;
      games += count;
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
