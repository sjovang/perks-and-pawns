import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { PieceType } from '../src/game';
import { INACTIVITY, HttpError } from './store';

/** Sign-in sessions last this long from the moment of sign-in; there is no sliding renewal. */
export const SESSION_TTL = '30 days';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export type Account = { id: string; username: string | null };
type Profile = Account & { rating: number; avatar: PieceType };

const newToken = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest();

/**
 * Accounts hold the minimum needed to recognize a returning player: the identity provider's opaque subject
 * identifier and a chosen username. Session tokens are stored only as SHA-256 digests.
 */
export class AccountStore {
  constructor(private readonly pool: pg.Pool) {}

  /** Finds or creates the account for a verified provider identity, then starts a session for it. New accounts have no username yet. */
  async signIn(provider: string, subject: string): Promise<{ token: string; account: Account }> {
    const token = newToken();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize first sign-ins for one identity so concurrent callbacks cannot create two accounts.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${provider}:${subject}`]);
      const existing = await client.query<Account>(
        `SELECT u.id, u.username FROM user_identities i JOIN users u ON u.id = i.user_id
         WHERE i.provider = $1 AND i.subject = $2`,
        [provider, subject],
      );
      let account = existing.rows[0];
      if (!account) {
        account = { id: randomUUID(), username: null };
        await client.query('INSERT INTO users (id) VALUES ($1)', [account.id]);
        await client.query('INSERT INTO user_identities (provider, subject, user_id) VALUES ($1, $2, $3)', [provider, subject, account.id]);
      }
      await client.query(
        'INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3::interval)',
        [digest(token), account.id, SESSION_TTL],
      );
      await client.query('COMMIT');
      return { token, account };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async find(token: string): Promise<Profile | null> {
    const { rows } = await this.pool.query<Profile>(
      `SELECT u.id, u.username, u.rating, u.avatar FROM user_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [digest(token)],
    );
    return rows[0] ?? null;
  }

  async setAvatar(token: string, avatar: PieceType): Promise<void> {
    const result = await this.pool.query(
      `UPDATE users u SET avatar = $2 FROM user_sessions s
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id AND u.username IS NOT NULL`,
      [digest(token), avatar],
    );
    if (!result.rowCount) {
      if (await this.find(token)) throw new HttpError(409, 'Choose a username first.');
      throw new HttpError(401, 'Sign in to continue.');
    }
  }

  /** Claims a username for an account that has none. Usernames are unique regardless of letter case and cannot be changed afterwards. */
  async setUsername(token: string, username: string): Promise<Account> {
    try {
      const { rows } = await this.pool.query<Account>(
        `UPDATE users u SET username = $2 FROM user_sessions s
         WHERE s.token_hash = $1 AND s.expires_at > now() AND u.id = s.user_id AND u.username IS NULL
         RETURNING u.id, u.username`,
        [digest(token), username],
      );
      if (rows[0]) return rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new HttpError(409, 'That username is taken.');
      throw error;
    }
    throw (await this.find(token)) ? new HttpError(409, 'This account already has a username.') : new HttpError(401, 'Sign in to continue.');
  }

  async signOut(token: string): Promise<void> {
    await this.pool.query('DELETE FROM user_sessions WHERE token_hash = $1', [digest(token)]);
  }

  /** Permanently removes the account, its provider link and all of its sessions. */
  async deleteAccount(token: string): Promise<boolean> {
    const result = await this.pool.query(
      'DELETE FROM users WHERE id = (SELECT user_id FROM user_sessions WHERE token_hash = $1 AND expires_at > now())',
      [digest(token)],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /** Deletes expired sessions and accounts that never chose a username within INACTIVITY of signing in. */
  async cleanup(): Promise<{ sessions: number; accounts: number }> {
    const sessions = (await this.pool.query('DELETE FROM user_sessions WHERE expires_at <= now()')).rowCount ?? 0;
    const accounts = (await this.pool.query(
      'DELETE FROM users WHERE username IS NULL AND created_at < now() - $1::interval',
      [INACTIVITY],
    )).rowCount ?? 0;
    return { sessions, accounts };
  }
}
