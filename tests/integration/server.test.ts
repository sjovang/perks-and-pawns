import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, RateLimiter } from '../../server/app';
import { createPool, ensureAppRole, migrate } from '../../server/db';
import { GameStore } from '../../server/store';

// Requires a PostgreSQL role that can create databases, e.g. TEST_DATABASE_URL=postgres://postgres:pass@127.0.0.1:5432/postgres
const adminUrl = process.env.TEST_DATABASE_URL;
const database = `night_gambit_test_${process.pid}_${Date.now()}`;
const urlFor = (user?: { name: string; password: string }) => {
  const url = new URL(adminUrl!);
  url.pathname = `/${database}`;
  if (user) { url.username = user.name; url.password = user.password; }
  return url.toString();
};

type Instance = { url: string; pool: pg.Pool; server: Server };
const instances: Instance[] = [];

async function startInstance(options: { limiter?: RateLimiter; feedbackLimiter?: RateLimiter; user?: { name: string; password: string } } = {}): Promise<Instance> {
  const pool = createPool({ connectionString: urlFor(options.user), max: 4 });
  const handler = createHandler(new GameStore(pool), { staticRoot: 'dist', limiter: options.limiter, feedbackLimiter: options.feedbackLimiter });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const instance = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, pool, server };
  instances.push(instance);
  return instance;
}

async function stopInstance(instance: Instance) {
  await new Promise(resolve => instance.server.close(resolve));
  await instance.pool.end();
  instances.splice(instances.indexOf(instance), 1);
}

async function call(base: string, path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const response = await fetch(base + path, {
    method: init.method ?? 'GET',
    headers: { ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: response.status, body: await response.json() };
}

let admin: pg.Pool;
let db: pg.Pool;

describe.skipIf(!adminUrl)('PostgreSQL-backed game server', () => {
  beforeAll(async () => {
    process.env.DATABASE_SSL = 'disable';
    admin = createPool({ connectionString: adminUrl, max: 1 });
    await admin.query(`CREATE DATABASE ${database}`);
    db = createPool({ connectionString: urlFor(), max: 4 });
  });

  afterAll(async () => {
    for (const instance of [...instances]) await stopInstance(instance);
    await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin?.query('DROP ROLE IF EXISTS night_gambit_test_app');
    await admin?.end();
  });

  it('applies migrations once, including when run concurrently, and reports readiness', async () => {
    const before = await startInstance();
    expect((await call(before.url, '/healthz')).status).toBe(200);
    expect((await call(before.url, '/readyz')).status).toBe(503);
    const results = await Promise.all([migrate(db), migrate(db), migrate(db)]);
    expect(results.flat()).toEqual([1, 2]);
    expect(await migrate(db)).toEqual([]);
    expect((await call(before.url, '/readyz')).status).toBe(200);
    await stopInstance(before);
  });

  it('runs with a least-privilege runtime role', async () => {
    const user = { name: 'night_gambit_test_app', password: `pw-${Date.now()}'"` };
    await ensureAppRole(db, user.name, user.password);
    await ensureAppRole(db, user.name, user.password);
    const app = await startInstance({ user });
    const created = await call(app.url, '/api/rooms', { method: 'POST' });
    expect(created.status).toBe(201);
    expect((await call(app.url, `/api/rooms/${created.body.id}`, { token: created.body.token })).status).toBe(200);
    const appPool = createPool({ connectionString: urlFor(user), max: 1 });
    expect(await call(app.url, '/api/feedback', { method: 'POST', body: { message: 'A helpful suggestion.' } })).toEqual({ status: 201, body: { ok: true } });
    await expect(appPool.query('SELECT * FROM feedback')).rejects.toThrow();
    await expect(appPool.query('CREATE TABLE intruder (id int)')).rejects.toThrow();
    await expect(appPool.query('DROP TABLE games')).rejects.toThrow();
    await appPool.end();
    await stopInstance(app);
  });

  it('stores feedback separately, validates messages, and limits submissions without limiting games', async () => {
    const app = await startInstance({ feedbackLimiter: new RateLimiter(6, 60_000) });
    const send = (body: unknown) => call(app.url, '/api/feedback', { method: 'POST', body });
    expect((await send({})).status).toBe(400);
    expect((await send({ message: 42 })).status).toBe(400);
    expect((await send({ message: 'bad\0message' })).status).toBe(400);
    expect((await send({ message: '   ' })).status).toBe(400);
    expect((await send({ message: 'x'.repeat(2001) })).status).toBe(400);
    expect(await send({ message: '  Great game!  ' })).toEqual({ status: 201, body: { ok: true } });
    expect((await send({ message: 'Another idea' })).status).toBe(429);
    expect((await call(app.url, '/api/rooms', { method: 'POST' })).status).toBe(201);
    const rows = await db.query('SELECT message FROM feedback WHERE message = $1', ['Great game!']);
    expect(rows.rows).toEqual([{ message: 'Great game!' }]);
  });

  it('shares games between servers and survives server replacement', async () => {
    const a = await startInstance(), b = await startInstance();
    const white = (await call(a.url, '/api/rooms', { method: 'POST' })).body;
    const black = (await call(b.url, `/api/rooms/${white.id}/join`, { method: 'POST' })).body;
    expect(black.side).toBe('black');
    expect(await call(a.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'setup', interval: 8 } })).toEqual({ status: 200, body: { ok: true } });
    const draft: string[] = (await call(b.url, `/api/rooms/${white.id}`, { token: black.token })).body.draft;
    await call(b.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'ban', id: draft[0] } });
    await call(a.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: black.token, body: { type: 'ban', id: draft[1] } });
    expect(await call(b.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'move', from: [6, 4], to: [4, 4] } })).toEqual({
      status: 200, body: { ok: true, move: { from: [6, 4], to: [4, 4], boardSize: 8 } },
    });

    await stopInstance(a);
    await stopInstance(b);
    const c = await startInstance();
    const whiteView = (await call(c.url, `/api/rooms/${white.id}`, { token: white.token })).body;
    const blackView = (await call(c.url, `/api/rooms/${white.id}`, { token: black.token })).body;
    expect(whiteView).toMatchObject({ side: 'white', turn: 'black', phase: 'playing', interval: 8, joined: true, online: true });
    expect(whiteView.board[4][4]).toMatchObject({ side: 'white', type: 'pawn' });
    // Fog of war: neither player receives the opponent's back rank.
    expect(whiteView.board[0][0]).toBeNull();
    expect(blackView.board[7][0]).toBeNull();
    expect(blackView.board[4][4]).toBeNull();
    expect(whiteView.moves).toEqual([{ side: 'white', from: 'e2', to: 'e4' }]);
    expect(blackView.moves).toEqual([{ side: 'white', from: null, to: null }]);

    const events = await db.query('SELECT seq, type, side FROM game_events WHERE game_id = $1 ORDER BY seq', [white.id]);
    expect(events.rows.map(row => [row.seq, row.type, row.side])).toEqual([
      [1, 'created', 'white'], [2, 'joined', 'black'], [3, 'setup', 'white'], [4, 'ban', 'white'], [5, 'ban', 'black'], [6, 'move', 'white'],
    ]);
    const stored = await db.query('SELECT token_hash FROM game_seats WHERE game_id = $1', [white.id]);
    expect(stored.rows.map(row => row.token_hash.toString())).not.toContain(white.token);
  });

  it('returns only the mover’s committed landing when fog shortens a capture', async () => {
    const server = await startInstance();
    const white = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${white.id}`;
    const black = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const board = Array.from({ length: 8 }, () => Array<{ side: string; type: string } | null>(8).fill(null));
    board[7][0] = { side: 'white', type: 'king' };
    board[7][3] = { side: 'white', type: 'queen' };
    board[4][3] = { side: 'black', type: 'rook' };
    board[0][7] = { side: 'black', type: 'king' };
    await db.query(`UPDATE games SET snapshot = snapshot || $2::jsonb WHERE id = $1`, [white.id, JSON.stringify({ board, phase: 'playing' })]);
    expect((await call(server.url, room, { token: white.token })).body.board[4][3]).toBeNull();

    const action = (token: string) => call(server.url, `${room}/action`, {
      method: 'POST', token, body: { type: 'move', from: [7, 3], to: [2, 3] },
    });
    expect(await action(white.token)).toEqual({
      status: 200, body: { ok: true, move: { from: [7, 3], to: [4, 3], boardSize: 8 } },
    });
    const rejected = await action(black.token);
    expect(rejected.status).toBe(400);
    expect(rejected.body).not.toHaveProperty('move');
    const whiteView = (await call(server.url, room, { token: white.token })).body;
    expect(whiteView.board[4][3]).toEqual({ side: 'white', type: 'queen' });
    expect(whiteView.notice).toBe('Move stopped at d4.');
    const blackView = (await call(server.url, room, { token: black.token })).body;
    expect(blackView).not.toHaveProperty('move');
    expect(blackView.notice).toBe('');
    expect(blackView.moves).toEqual([{ side: 'white', from: null, to: null }]);
  });

  it('shows only visible opponent squares and preserves the coordinates used before expansion', async () => {
    const server = await startInstance();
    const white = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${white.id}`;
    const black = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const act = async (token: string, body: unknown) => {
      expect((await call(server.url, `${room}/action`, { method: 'POST', token, body })).status).toBe(200);
    };
    const view = (token: string) => call(server.url, room, { token });
    await act(white.token, { type: 'setup', interval: 6 });
    const { draft, moves } = (await view(white.token)).body;
    expect(moves).toEqual([]);
    await act(white.token, { type: 'ban', id: draft[0] });
    await act(black.token, { type: 'ban', id: draft[1] });
    await act(white.token, { type: 'move', from: [6, 4], to: [4, 4] });
    await act(black.token, { type: 'move', from: [1, 3], to: [3, 3] });
    const firstMoves = [
      { side: 'white', from: 'e2', to: 'e4' },
      { side: 'black', from: null, to: 'd5' },
    ];
    expect((await view(white.token)).body.moves).toEqual(firstMoves);

    // Supply the expansion choice directly so this doesn't depend on a random offer.
    await db.query(`UPDATE games SET snapshot = snapshot || '{"phase":"choice","offered":["expand"]}'::jsonb WHERE id = $1`, [white.id]);
    await act(white.token, { type: 'power', id: 'expand' });
    await act(white.token, { type: 'move', from: [7, 1], to: [6, 1] });
    expect((await view(white.token)).body.moves).toEqual([...firstMoves, { side: 'white', from: 'b3', to: 'b4' }]);

    // Old events lack a record of what the opponent saw.
    await db.query(`UPDATE game_events SET payload = payload - 'opponentVisibility' WHERE game_id = $1 AND type = 'move' AND side = 'black'`, [white.id]);
    expect((await view(white.token)).body.moves[1]).toEqual({ side: 'black', from: null, to: null });
    expect((await view(black.token)).body.moves[1]).toEqual({ side: 'black', from: 'd7', to: 'd5' });
  });

  it('serializes racing joins and moves, and rejected actions change nothing', async () => {
    const server = await startInstance();
    const white = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const joins = await Promise.all(Array.from({ length: 6 }, () => call(server.url, `/api/rooms/${white.id}/join`, { method: 'POST' })));
    expect(joins.map(join => join.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    const black = joins.find(join => join.status === 200)!.body;
    expect((await call(server.url, `/api/rooms/${white.id}`, { token: 'not-a-seat' })).status).toBe(401);
    expect((await call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: 'not-a-seat', body: { type: 'setup', interval: 6 } })).status).toBe(401);

    await call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'setup', interval: 6 } });
    const draft: string[] = (await call(server.url, `/api/rooms/${white.id}`, { token: white.token })).body.draft;
    await call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'ban', id: draft[0] } });
    await call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: black.token, body: { type: 'ban', id: draft[1] } });

    const before = (await db.query('SELECT snapshot, revision FROM games WHERE id = $1', [white.id])).rows[0];
    const rejected: [string, unknown][] = [
      [black.token, { type: 'move', from: [1, 0], to: [2, 0] }],
      [white.token, { type: 'move', from: [6, 4], to: [3, 4] }],
      [white.token, { type: 'warp' }],
      [white.token, null],
    ];
    for (const [token, body] of rejected) {
      expect((await call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token, body })).status).toBe(400);
    }
    const unchanged = (await db.query('SELECT snapshot, revision FROM games WHERE id = $1', [white.id])).rows[0];
    expect(unchanged).toEqual(before);

    const moves = await Promise.all([
      call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'move', from: [6, 4], to: [4, 4] } }),
      call(server.url, `/api/rooms/${white.id}/action`, { method: 'POST', token: white.token, body: { type: 'move', from: [6, 3], to: [4, 3] } }),
    ]);
    expect(moves.map(move => move.status).sort()).toEqual([200, 400]);
    const after = (await db.query(`SELECT revision, (SELECT count(*)::int FROM game_events WHERE game_id = $1 AND type = 'move') AS moves FROM games WHERE id = $1`, [white.id])).rows[0];
    expect(after).toEqual({ revision: before.revision + 1, moves: 1 });
  });

  it('expires inactive unfinished games but keeps finished games and their history', async () => {
    const server = await startInstance();
    const stale = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const finished = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const finishedBlack = (await call(server.url, `/api/rooms/${finished.id}/join`, { method: 'POST' })).body;
    const act = (token: string, body: unknown) => call(server.url, `/api/rooms/${finished.id}/action`, { method: 'POST', token, body });
    await act(finished.token, { type: 'setup', interval: 6 });
    const draft: string[] = (await call(server.url, `/api/rooms/${finished.id}`, { token: finished.token })).body.draft;
    await act(finished.token, { type: 'ban', id: draft[0] });
    await act(finishedBlack.token, { type: 'ban', id: draft[1] });
    await act(finished.token, { type: 'move', from: [6, 5], to: [5, 5] });
    await act(finishedBlack.token, { type: 'move', from: [1, 4], to: [3, 4] });
    await act(finished.token, { type: 'move', from: [6, 6], to: [4, 6] });
    await act(finishedBlack.token, { type: 'move', from: [0, 3], to: [4, 7] });
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: finished.token })).body.phase).toBe('over');

    await db.query(`UPDATE games SET last_activity_at = now() - interval '25 hours' WHERE id = ANY($1)`, [[stale.id, finished.id]]);
    expect((await call(server.url, `/api/rooms/${stale.id}`, { token: stale.token })).status).toBe(404);
    expect((await call(server.url, `/api/rooms/${stale.id}/join`, { method: 'POST' })).status).toBe(404);
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: finished.token })).status).toBe(200);

    await db.query(`UPDATE game_seats SET last_seen_at = now() - interval '25 hours' WHERE game_id = $1 AND side = 'black'`, [finished.id]);
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: finishedBlack.token })).status).toBe(401);

    const removed = await new GameStore(db).cleanup(1);
    expect(removed.games).toBeGreaterThanOrEqual(1);
    expect(removed.seats).toBeGreaterThanOrEqual(1);
    const games = await db.query('SELECT id, status, result FROM games WHERE id = ANY($1)', [[stale.id, finished.id]]);
    expect(games.rows).toEqual([{ id: finished.id, status: 'finished', result: { winner: 'black', reason: 'checkmate' } }]);
    const history = await db.query('SELECT type FROM game_events WHERE game_id = $1 ORDER BY seq', [finished.id]);
    expect(history.rows.at(-1)).toEqual({ type: 'finished' });
    const seats = await db.query('SELECT side FROM game_seats WHERE game_id = $1', [finished.id]);
    expect(seats.rows).toEqual([{ side: 'white' }]);
  });

  it('rate-limits room creation and joining', async () => {
    const server = await startInstance({ limiter: new RateLimiter(2, 60000) });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await call(server.url, '/api/rooms', { method: 'POST' })).status);
    expect(statuses).toEqual([201, 201, 429]);
  });
});
