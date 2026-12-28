import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { Side } from '../src/game';
import { HttpError, type GameStore } from './store';

/** An unanswered challenge can be accepted for this long after it is sent. */
export const CHALLENGE_TTL = '24 hours';
export const challengeIdPattern = /^[A-Za-z0-9_-]{16,64}$/;

export type ChallengeRole = 'host' | 'opponent';
export type ChallengeState = 'pending' | 'accepted' | 'cancelled' | 'expired';
/**
 * GET /api/challenges/:id. `role` is null when the signed-in account is not one of the two Discord accounts.
 * `game` is the game ID once the requester holds a seat in it.
 */
export type ChallengeView = { role: ChallengeRole | null; state: ChallengeState; hostJoined: boolean; opponentJoined: boolean; game: string | null };
export type ChallengeSeat = { id: string; token: string; side: Side };

type Row = {
  host_subject: string; opponent_subject: string; game_id: string | null;
  host_side: Side | null; opponent_side: Side | null; status: 'pending' | 'cancelled'; expired: boolean;
};

const newId = () => randomBytes(18).toString('base64url');
const notFound = () => new HttpError(404, 'This challenge doesn’t exist or was removed.');
const columns = `host_subject, opponent_subject, game_id, host_side, opponent_side, status, expires_at <= now() AS expired`;
/** The challenge's game changed between the unlocked read and the lock; the transaction is retried. */
class Moved extends Error {}

/**
 * Direct challenges between two Discord accounts. Only the account a seat was reserved for can claim it, and only
 * through accept(); the room's shared join link refuses challenge games.
 */
export class ChallengeStore {
  constructor(private readonly pool: pg.Pool, private readonly games: GameStore, private readonly provider = 'discord') {}

  async create(hostSubject: string, opponentSubject: string): Promise<{ id: string }> {
    if (hostSubject === opponentSubject) throw new HttpError(400, 'You can’t challenge yourself.');
    const id = newId();
    await this.pool.query(
      `INSERT INTO game_challenges (id, host_subject, opponent_subject, expires_at) VALUES ($1, $2, $3, now() + $4::interval)`,
      [id, hostSubject, opponentSubject, CHALLENGE_TTL],
    );
    return { id };
  }

  private async role(client: pg.Pool | pg.PoolClient, row: Row, userId: string): Promise<ChallengeRole | null> {
    const { rows } = await client.query<{ subject: string }>(
      'SELECT subject FROM user_identities WHERE user_id = $1 AND provider = $2', [userId, this.provider],
    );
    const subject = rows[0]?.subject;
    return subject === row.host_subject ? 'host' : subject === row.opponent_subject ? 'opponent' : null;
  }

  async describe(id: string, userId: string): Promise<ChallengeView> {
    const { rows: [row] } = await this.pool.query<Row>(`SELECT ${columns} FROM game_challenges WHERE id = $1`, [id]);
    if (!row) throw notFound();
    const role = await this.role(this.pool, row, userId);
    const hostJoined = !!row.host_side, opponentJoined = !!row.opponent_side;
    const state: ChallengeState = row.status === 'cancelled' ? 'cancelled' : hostJoined && opponentJoined ? 'accepted' : row.expired ? 'expired' : 'pending';
    return { role, state, hostJoined, opponentJoined, game: role && row[`${role}_side`] ? row.game_id : null };
  }

  /**
   * Locks the challenge and its game in the same order as everything else: the game row first, then the challenge
   * (deleting a game locks its challenge through ON DELETE CASCADE).
   */
  private async lock(client: pg.PoolClient, id: string): Promise<Row> {
    const { rows: [seen] } = await client.query<{ game_id: string | null }>('SELECT game_id FROM game_challenges WHERE id = $1', [id]);
    if (!seen) throw notFound();
    if (seen.game_id) await client.query('SELECT 1 FROM games WHERE id = $1 FOR UPDATE', [seen.game_id]);
    const { rows: [row] } = await client.query<Row>(`SELECT ${columns} FROM game_challenges WHERE id = $1 FOR UPDATE`, [id]);
    if (!row) throw notFound();
    if (row.game_id !== seen.game_id) throw new Moved();
    return row;
  }

  private async locked<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.games.transaction(work);
      } catch (error) {
        if (!(error instanceof Moved)) throw error;
        if (attempt === 2) throw new HttpError(409, 'The challenge changed while you were answering it. Try again.');
      }
    }
  }

  /** Gives the requester their seat: creates the game on the first acceptance, then fills the other seat. Accepting again reissues the seat. */
  async accept(id: string, userId: string): Promise<ChallengeSeat> {
    return this.locked(async client => {
      const row = await this.lock(client, id);
      const role = await this.role(client, row, userId);
      if (!role) throw new HttpError(403, 'This challenge was sent to a different Discord account.');
      if (row.status === 'cancelled') throw new HttpError(410, 'This challenge was cancelled.');
      const held = row[`${role}_side`];
      if (held && row.game_id) return { id: row.game_id, ...(await this.games.reissueIn(client, row.game_id, held, userId)) };
      if (row.expired) throw new HttpError(410, 'This challenge has expired.');
      let seat: ChallengeSeat;
      if (row.game_id) seat = { id: row.game_id, ...(await this.games.joinIn(client, row.game_id, userId)) };
      else seat = await this.games.createIn(client, userId);
      await client.query(`UPDATE game_challenges SET game_id = $2, ${role}_side = $3 WHERE id = $1`, [id, seat.id, seat.side]);
      return seat;
    });
  }

  /** The challenger can withdraw until the opponent accepts; a game waiting for the opponent is removed. */
  async cancel(id: string, userId: string): Promise<void> {
    await this.locked(async client => {
      const row = await this.lock(client, id);
      if (await this.role(client, row, userId) !== 'host') throw new HttpError(403, 'Only the player who sent this challenge can cancel it.');
      if (row.opponent_side) throw new HttpError(409, 'Your opponent already accepted this challenge.');
      if (row.status === 'cancelled') return;
      await client.query(`UPDATE game_challenges SET status = 'cancelled', game_id = NULL, host_side = NULL WHERE id = $1`, [id]);
      if (row.game_id) await client.query('DELETE FROM games WHERE id = $1', [row.game_id]);
    });
  }

  /** Removes expired challenges. A game still waiting for one of the two accounts is removed with its challenge. */
  async cleanup(): Promise<number> {
    // Each removed game takes its challenge with it (ON DELETE CASCADE).
    const games = await this.pool.query(
      `DELETE FROM games WHERE id IN (
         SELECT game_id FROM game_challenges
         WHERE expires_at <= now() AND game_id IS NOT NULL AND (host_side IS NULL OR opponent_side IS NULL))`,
    );
    return (games.rowCount ?? 0) + ((await this.pool.query('DELETE FROM game_challenges WHERE expires_at <= now()')).rowCount ?? 0);
  }
}
