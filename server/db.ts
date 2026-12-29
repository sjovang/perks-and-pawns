import pg from 'pg';

export type DbConfig = { connectionString?: string; max?: number; applicationName?: string; ssl?: false };

/**
 * Connection settings come from DATABASE_URL or the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE, PGPORT).
 * TLS with certificate verification is the default; set DATABASE_SSL=disable only for a local database.
 */
export function createPool(config: DbConfig = {}): pg.Pool {
  const ssl = (process.env.DATABASE_SSL || 'verify') === 'disable' ? false : { rejectUnauthorized: true };
  const pool = new pg.Pool({
    connectionString: config.connectionString ?? process.env.DATABASE_URL,
    ssl: config.ssl ?? ssl,
    max: config.max ?? Number(process.env.DB_POOL_MAX || 10),
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 5000,
    query_timeout: 6000,
    application_name: config.applicationName ?? 'perks-and-pawns',
  });
  pool.on('error', error => console.error('Idle database connection failed:', error.message));
  return pool;
}

export const migrations: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'games',
    sql: `
      CREATE TABLE games (
        id text PRIMARY KEY,
        snapshot jsonb NOT NULL,
        snapshot_version integer NOT NULL,
        revision integer NOT NULL DEFAULT 0,
        status text NOT NULL CHECK (status IN ('active', 'finished')),
        result jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        last_activity_at timestamptz NOT NULL DEFAULT now(),
        finished_at timestamptz
      );
      CREATE INDEX games_unfinished_activity_idx ON games (last_activity_at) WHERE status <> 'finished';

      CREATE TABLE game_seats (
        game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
        side text NOT NULL CHECK (side IN ('white', 'black')),
        token_hash bytea NOT NULL,
        joined_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (game_id, side)
      );
      CREATE INDEX game_seats_last_seen_idx ON game_seats (last_seen_at);

      CREATE TABLE game_events (
        game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
        seq integer NOT NULL,
        type text NOT NULL,
        side text CHECK (side IN ('white', 'black')),
        payload jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (game_id, seq)
      );
    `,
  },
  {
    version: 2,
    name: 'feedback',
    sql: `
      CREATE TABLE feedback (
        id uuid PRIMARY KEY,
        message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    version: 3,
    name: 'accounts',
    // The only personal data kept is the provider's opaque subject identifier and the player's chosen username.
    sql: `
      CREATE TABLE users (
        id uuid PRIMARY KEY,
        username text CHECK (username ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,19}$'),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX users_username_key ON users (lower(username));
      CREATE INDEX users_unclaimed_idx ON users (created_at) WHERE username IS NULL;

      CREATE TABLE user_identities (
        provider text NOT NULL,
        subject text NOT NULL,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        PRIMARY KEY (provider, subject)
      );
      CREATE INDEX user_identities_user_idx ON user_identities (user_id);

      CREATE TABLE user_sessions (
        token_hash bytea PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL
      );
      CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);
      CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);
    `,
  },
  {
    version: 4,
    name: 'username-length',
    // NOT VALID enforces the new 6-32 character rule on every write without rejecting names chosen under the earlier 3-20 rule.
    sql: `
      ALTER TABLE users DROP CONSTRAINT users_username_check;
      ALTER TABLE users ADD CONSTRAINT users_username_check
        CHECK (username ~ '^[A-Za-z0-9][A-Za-z0-9_-]{5,31}$') NOT VALID;
    `,
  },
  {
    version: 5,
    name: 'ratings',
    // New players start at 1500, as on lichess.org. rating_history keeps one row per player per rated game, so a
    // player's rating can be charted over time; it is removed with the account.
    sql: `
      ALTER TABLE users
        ADD COLUMN rating smallint NOT NULL DEFAULT 1500,
        ADD COLUMN rating_peak smallint NOT NULL DEFAULT 1500,
        ADD COLUMN rated_games integer NOT NULL DEFAULT 0;

      ALTER TABLE game_seats ADD COLUMN user_id uuid REFERENCES users (id) ON DELETE SET NULL;
      CREATE INDEX game_seats_user_idx ON game_seats (user_id) WHERE user_id IS NOT NULL;

      CREATE TABLE rating_history (
        game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
        side text NOT NULL CHECK (side IN ('white', 'black')),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        rated_at timestamptz NOT NULL DEFAULT now(),
        score numeric(2, 1) NOT NULL CHECK (score IN (0, 0.5, 1)),
        opponent_rating smallint NOT NULL,
        expected_score numeric(3, 2) NOT NULL,
        k_factor smallint NOT NULL,
        rating_before smallint NOT NULL,
        rating_after smallint NOT NULL,
        PRIMARY KEY (game_id, side)
      );
      CREATE INDEX rating_history_user_idx ON rating_history (user_id, rated_at);
    `,
  },
  {
    version: 6,
    name: 'game-players',
    // Mirrors each seat's signed-in owner (game_seats.user_id) for profiles. Unlike seat credentials, links outlive seat
    // cleanup; deleting either side removes the link. Existing links come from rated games and current seats.
    sql: `
      CREATE TABLE game_players (
        game_id text NOT NULL REFERENCES games (id) ON DELETE CASCADE,
        side text NOT NULL CHECK (side IN ('white', 'black')),
        user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        PRIMARY KEY (game_id, side),
        UNIQUE (user_id, game_id)
      );
      INSERT INTO game_players (game_id, side, user_id)
      SELECT game_id, side, user_id FROM rating_history
      UNION
      SELECT game_id, side, user_id FROM game_seats WHERE user_id IS NOT NULL
      ON CONFLICT DO NOTHING;
    `,
  },
  {
    version: 7,
    name: 'seat-reactions',
    sql: `
      ALTER TABLE game_seats ADD COLUMN reaction_emoji text, ADD COLUMN reaction_sent_at timestamptz;
    `,
  },
  {
    version: 8,
    name: 'piece-avatars',
    sql: `
      ALTER TABLE users ADD COLUMN avatar text NOT NULL DEFAULT 'pawn'
        CHECK (avatar IN ('king', 'queen', 'rook', 'bishop', 'knight', 'pawn'));
    `,
  },
  {
    version: 9,
    name: 'discord-challenges',
    // A direct challenge sent from Discord. It keeps only the two Discord user IDs (the same opaque subjects Discord
    // sign-in stores) and which side each player took; the game row is created when the first player accepts.
    sql: `
      CREATE TABLE game_challenges (
        id text PRIMARY KEY,
        host_subject text NOT NULL,
        opponent_subject text NOT NULL CHECK (opponent_subject <> host_subject),
        game_id text UNIQUE REFERENCES games (id) ON DELETE CASCADE,
        host_side text CHECK (host_side IN ('white', 'black')),
        opponent_side text CHECK (opponent_side IN ('white', 'black')),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled')),
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      );
      CREATE INDEX game_challenges_expires_idx ON game_challenges (expires_at);
    `,
  },
  {
    version: 10,
    name: 'rematches',
    sql: `ALTER TABLE games ADD COLUMN rematch jsonb;`,
  },
];

export const latestSchemaVersion = Math.max(...migrations.map(migration => migration.version));
const appTables = ['games', 'game_seats', 'game_events', 'game_players', 'users', 'user_identities', 'user_sessions', 'rating_history', 'game_challenges'];

export async function migrate(pool: pg.Pool, log: (message: string) => void = () => {}): Promise<number[]> {
  const client = await pool.connect();
  const applied: number[] = [];
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('night-gambit-migrations'))");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map(row => row.version));
    for (const migration of migrations.filter(item => !done.has(item.version)).sort((a, b) => a.version - b.version)) {
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [migration.version, migration.name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      applied.push(migration.version);
      log(`Applied migration ${migration.version} (${migration.name}).`);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('night-gambit-migrations'))").catch(() => {});
    client.release();
  }
}

/** Creates or updates the least-privilege runtime role; requires a role with CREATEROLE (the server administrator). */
export async function ensureAppRole(pool: pg.Pool, user: string, password: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(user)) throw new Error('APP_DB_USER must be a lowercase PostgreSQL identifier.');
  const client = await pool.connect();
  try {
    const exists = (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user])).rowCount;
    const literal = client.escapeLiteral(password);
    await client.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${user} WITH LOGIN PASSWORD ${literal}`);
    const database = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name;
    await client.query(`GRANT CONNECT ON DATABASE ${client.escapeIdentifier(database)} TO ${user}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${user}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${appTables.join(', ')} TO ${user}`);
    await client.query(`GRANT SELECT, INSERT, DELETE ON feedback TO ${user}`);
    await client.query(`GRANT SELECT ON schema_migrations TO ${user}`);
  } finally {
    client.release();
  }
}
