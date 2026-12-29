import { createServer, type Server } from 'node:http';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHandler, RateLimiter } from '../../server/app';
import { AccountStore } from '../../server/accounts';
import { createPool, ensureAppRole, migrate } from '../../server/db';
import type { AuthConfig } from '../../server/oidc';
import { GameStore } from '../../server/store';
import { ChallengeStore } from '../../server/challenges';
import { discordPublicKey } from '../../server/discord';
import { statisticsPeriods } from '../../server/power-statistics';
import { powers } from '../../src/powerups';
import { startFakeIdp, type FakeIdp } from '../fake-idp';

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

type StartOptions = {
  limiter?: RateLimiter; feedbackLimiter?: RateLimiter; feedbackPassword?: string; authLimiter?: RateLimiter; auth?: AuthConfig; user?: { name: string; password: string };
  discordKey?: KeyObject;
};

async function startInstance(options: StartOptions = {}): Promise<Instance> {
  const pool = createPool({ connectionString: urlFor(options.user), max: 4 });
  const store = new GameStore(pool);
  const handler = createHandler(store, {
    staticRoot: 'dist', limiter: options.limiter, feedbackLimiter: options.feedbackLimiter, feedbackPassword: options.feedbackPassword, authLimiter: options.authLimiter,
    ...(options.auth ? { accounts: new AccountStore(pool), auth: options.auth, challenges: new ChallengeStore(pool, store), discordPublicKey: options.discordKey } : {}),
  });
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

async function call(base: string, path: string, init: { method?: string; token?: string; body?: unknown; cookie?: string } = {}) {
  const response = await fetch(base + path, {
    method: init.method ?? 'GET',
    headers: {
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.cookie ? { cookie: init.cookie } : {}),
    },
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
    expect(results.flat()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await migrate(db)).toEqual([]);
    expect((await call(before.url, '/readyz')).status).toBe(200);
    await stopInstance(before);
  });

  it('runs with a least-privilege runtime role', async () => {
    const user = { name: 'night_gambit_test_app', password: `pw-${Date.now()}'"` };
    await ensureAppRole(db, user.name, user.password);
    await ensureAppRole(db, user.name, user.password);
    const app = await startInstance({ user, feedbackPassword: 'review-password' });
    const created = await call(app.url, '/api/rooms', { method: 'POST' });
    expect(created.status).toBe(201);
    expect((await call(app.url, `/api/rooms/${created.body.id}`, { token: created.body.token })).status).toBe(200);
    const appPool = createPool({ connectionString: urlFor(user), max: 1 });
    expect(await call(app.url, '/api/feedback', { method: 'POST', body: { message: 'A helpful suggestion.' } })).toEqual({ status: 201, body: { ok: true } });
    const authorization = `Basic ${Buffer.from('feedback:review-password').toString('base64')}`;
    const review = await fetch(`${app.url}/feedback`, { headers: { authorization } });
    expect(await review.text()).toContain('A helpful suggestion.');
    expect((await fetch(`${app.url}/statistics`, { headers: { authorization } })).status).toBe(200);
    const feedback = await appPool.query<{ id: string }>('SELECT id FROM feedback WHERE message = $1', ['A helpful suggestion.']);
    const deleted = await fetch(`${app.url}/feedback/${feedback.rows[0].id}/discard`, {
      method: 'POST', headers: { authorization, origin: app.url }, redirect: 'manual',
    });
    expect(deleted.status).toBe(303);
    expect((await appPool.query('SELECT id FROM feedback WHERE id = $1', [feedback.rows[0].id])).rowCount).toBe(0);
    await expect(appPool.query('CREATE TABLE intruder (id int)')).rejects.toThrow();
    await expect(appPool.query('DROP TABLE games')).rejects.toThrow();
    await appPool.end();
    await stopInstance(app);
  });

  it('lists feedback in chronological order and discards only the requested message', async () => {
    const app = await startInstance({ feedbackPassword: 'review-password' });
    const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
    await db.query(`INSERT INTO feedback (id, message, created_at) VALUES
      ($1, 'First message', '2020-01-01T00:00:00Z'), ($2, 'Second message', '2020-01-02T00:00:00Z')`, ids);
    const headers = { authorization: `Basic ${Buffer.from('feedback:review-password').toString('base64')}` };
    const page = await (await fetch(`${app.url}/feedback`, { headers })).text();
    expect(page.indexOf('First message')).toBeLessThan(page.indexOf('Second message'));
    expect((await fetch(`${app.url}/feedback/${ids[0]}/discard`, { method: 'POST', headers: { ...headers, origin: app.url }, redirect: 'manual' })).status).toBe(303);
    expect((await db.query('SELECT id FROM feedback WHERE id = ANY($1::uuid[])', [ids])).rows).toEqual([{ id: ids[1] }]);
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

  it('aggregates guest-game bans, resolved choices and outcomes by completion period', async () => {
    const app = await startInstance({ feedbackPassword: 'review-password' });
    const store = new GameStore(app.pool);
    const headers = { authorization: `Basic ${Buffer.from('feedback:review-password').toString('base64')}` };
    const path = `${app.url}/statistics`;
    expect((await fetch(path)).status).toBe(401);
    expect((await fetch(path, { headers: { authorization: 'Basic d3Jvbmc6d3Jvbmc=' } })).status).toBe(401);
    expect((await fetch(path, { method: 'POST', headers })).status).toBe(405);

    const ids = ['stats-recent', 'stats-previous', 'stats-active'];
    try {
      await db.query(`INSERT INTO games (id, snapshot, snapshot_version, status, result, finished_at) VALUES
        ($1, '{"draft":["scout","smoke"]}', 1, 'finished', '{"winner":"white"}', now() - interval '5 days'),
        ($2, '{"draft":["scout","smoke"]}', 1, 'finished', '{"winner":null}', now() - interval '40 days'),
        ($3, '{"draft":["scout","smoke"]}', 1, 'active', NULL, NULL)`, ids);
      await db.query(`INSERT INTO game_events (game_id, seq, type, side, payload) VALUES
        ($1, 1, 'ban', 'white', '{"power":"smoke"}'),
        ($1, 2, 'offer', 'white', '{"powers":["scout","recon"]}'),
        ($1, 3, 'offer', 'black', '{"powers":["scout","expand"]}'),
        ($1, 4, 'power', 'white', '{"power":"scout"}'),
        ($1, 5, 'power', 'black', '{"power":"scout"}'),
        ($1, 6, 'offer', 'white', '{"powers":["watch","scout"]}'),
        ($1, 7, 'power', 'white', '{"power":"scout","offered":["recon","scout"]}'),
        ($1, 8, 'offer', 'black', '{"powers":["scout","recon"]}'),
        ($1, 9, 'pick', 'black', '{"power":"recon","offered":["scout","recon"]}'),
        ($1, 10, 'power', 'black', '{"power":"recon"}'),
        ($2, 1, 'power', 'black', '{"power":"scout"}'),
        ($3, 1, 'ban', 'white', '{"power":"scout"}')`, ids);

      const all = await store.powerStatistics(statisticsPeriods[0]);
      expect(all).toMatchObject({ games: 2, offers: 4, choices: 4 });
      expect(all.cards).toEqual(expect.arrayContaining([
        { id: 'scout', drafted: 2, banned: 0, choices: 4, picked: 3, activations: 4, wins: 1, losses: 1, draws: 1 },
        { id: 'recon', drafted: 0, banned: 0, choices: 3, picked: 1, activations: 1, wins: 0, losses: 1, draws: 0 },
        { id: 'smoke', drafted: 2, banned: 1, choices: 0, picked: 0, activations: 0, wins: 0, losses: 0, draws: 0 },
      ]));
      expect(all.pairs).toHaveLength(2);
      expect(all.pairs).toEqual(expect.arrayContaining([
        { first: 'recon', second: 'scout', firstPicks: 1, secondPicks: 2 },
        { first: 'expand', second: 'scout', firstPicks: 0, secondPicks: 1 },
      ]));
      expect(await store.powerStatistics(statisticsPeriods[2])).toMatchObject({
        games: 1, offers: 0, choices: 0, pairs: [],
        cards: expect.arrayContaining([expect.objectContaining({ id: 'scout', activations: 1, draws: 1 })]),
      });
      const page = await fetch(`${path}?period=30&order=picks`, { headers });
      expect(page.status).toBe(200);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('x-robots-tag')).toContain('noindex');
      expect(await page.text()).toContain('<strong>1</strong> completed games');
      const head = await fetch(path, { method: 'HEAD', headers });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
    } finally {
      await db.query('DELETE FROM games WHERE id = ANY($1::text[])', [ids]);
      await stopInstance(app);
    }
  });

  it('shares games between servers and survives server replacement', async () => {
    const a = await startInstance(), b = await startInstance();
    const host = (await call(a.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const view = (token: string) => call(b.url, room, { token });
    const act = (token: string, body: unknown) => call(a.url, `${room}/action`, { method: 'POST', token, body });
    expect((await view(host.token)).body).toMatchObject({ host: true, side: host.side, phase: 'setup', joined: false });
    expect(await act(host.token, { type: 'setup', interval: 8 })).toEqual({ status: 200, body: { ok: true } });
    const waiting = (await view(host.token)).body;
    expect(waiting).toMatchObject({ phase: 'ban', interval: 8, joined: false });
    expect((await act(host.token, { type: 'ban', id: waiting.draft[0] })).status).toBe(409);
    const guest = (await call(b.url, `${room}/join`, { method: 'POST' })).body;
    expect([host.side, guest.side].sort()).toEqual(['black', 'white']);
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const guestView = (await view(guest.token)).body;
    expect(guestView).toMatchObject({ host: false, joined: true, draft: waiting.draft });
    const draft: string[] = guestView.draft;
    await call(b.url, `${room}/action`, { method: 'POST', token: white.token, body: { type: 'ban', id: draft[0] } });
    await act(black.token, { type: 'ban', id: draft[1] });
    expect(await call(b.url, `${room}/action`, { method: 'POST', token: white.token, body: { type: 'move', from: [6, 4], to: [4, 4] } })).toEqual({
      status: 200, body: { ok: true, move: { from: [6, 4], to: [4, 4], boardSize: 8 } },
    });

    await stopInstance(a);
    await stopInstance(b);
    const c = await startInstance();
    const whiteView = (await call(c.url, room, { token: white.token })).body;
    const blackView = (await call(c.url, room, { token: black.token })).body;
    expect(whiteView).toMatchObject({ side: 'white', turn: 'black', phase: 'playing', interval: 8, joined: true, online: true });
    expect(whiteView.initiative).toBe(blackView.initiative);
    expect(whiteView.initiative).toBe(-0.2);
    expect(whiteView.board[4][4]).toMatchObject({ side: 'white', type: 'pawn' });
    // Fog of war: neither player receives the opponent's back rank.
    expect(whiteView.board[0][0]).toBeNull();
    expect(blackView.board[7][0]).toBeNull();
    expect(blackView.board[4][4]).toBeNull();
    expect(whiteView.moves).toEqual([{ side: 'white', from: 'e2', to: 'e4', piece: 'pawn' }]);
    expect(blackView.moves).toEqual([{ side: 'white', from: null, to: null }]);

    const events = await db.query('SELECT seq, type, side FROM game_events WHERE game_id = $1 ORDER BY seq', [host.id]);
    expect(events.rows.map(row => [row.seq, row.type, row.side])).toEqual([
      [1, 'created', host.side], [2, 'setup', host.side], [3, 'joined', guest.side], [4, 'ban', 'white'], [5, 'ban', 'black'], [6, 'move', 'white'],
    ]);
    const stored = await db.query('SELECT token_hash FROM game_seats WHERE game_id = $1', [host.id]);
    expect(stored.rows.map(row => row.token_hash.toString())).not.toContain(white.token);
  });

  it('saves the host’s fog setting and shows full move history to both seats when fog is off', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const act = (token: string, body: unknown) => call(server.url, `${room}/action`, { method: 'POST', token, body });
    const view = async (token: string) => (await call(server.url, room, { token })).body;
    expect((await act(host.token, { type: 'setup', interval: 6, fogOfWar: 'false' })).status).toBe(400);
    expect((await act(host.token, { type: 'setup', interval: 6, initiativeEnabled: 'false' })).status).toBe(400);
    expect((await act(host.token, { type: 'setup', interval: 6, fogOfWar: false, initiativeEnabled: false })).status).toBe(200);
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const { draft } = await view(guest.token);
    expect((await act(white.token, { type: 'ban', id: draft[0] })).status).toBe(200);
    expect((await act(black.token, { type: 'ban', id: draft[1] })).status).toBe(200);
    expect((await act(white.token, { type: 'move', from: [6, 4], to: [4, 4] })).status).toBe(200);
    const blackView = await view(black.token);
    expect(blackView).toMatchObject({
      phase: 'playing', fogOfWar: false, initiativeEnabled: false, initiative: null, threatened: [], attacking: [], attackTargets: [],
      moves: [{ side: 'white', from: 'e2', to: 'e4' }],
    });
    expect(blackView.board[7][0]).toEqual({ side: 'white', type: 'rook' });
    const whiteView = await view(white.token);
    expect(whiteView.initiativeEnabled).toBe(false);
    expect(whiteView.board[0][0]).toEqual({ side: 'black', type: 'rook' });
  });

  it('returns only the mover’s committed landing when fog shortens a capture', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const board = Array.from({ length: 8 }, () => Array<{ side: string; type: string } | null>(8).fill(null));
    board[7][0] = { side: 'white', type: 'king' };
    board[7][3] = { side: 'white', type: 'queen' };
    board[4][3] = { side: 'black', type: 'rook' };
    board[0][7] = { side: 'black', type: 'king' };
    await db.query(`UPDATE games SET snapshot = snapshot || $2::jsonb WHERE id = $1`, [host.id, JSON.stringify({ board, phase: 'playing' })]);
    expect((await call(server.url, room, { token: white.token })).body.board[4][3]).toBeNull();

    const action = (token: string) => call(server.url, `${room}/action`, {
      method: 'POST', token, body: { type: 'move', from: [7, 3], to: [2, 3] },
    });
    expect(await action(white.token)).toEqual({
      status: 200, body: { ok: true, move: { from: [7, 3], to: [4, 3], boardSize: 8, notice: 'Path to d6 was blocked at d4. Captured a rook there.' } },
    });
    const rejected = await action(black.token);
    expect(rejected.status).toBe(400);
    expect(rejected.body).not.toHaveProperty('move');
    const whiteView = (await call(server.url, room, { token: white.token })).body;
    expect(whiteView.board[4][3]).toEqual({ side: 'white', type: 'queen' });
    expect(whiteView.notice).toBe('Path to d6 was blocked at d4. Captured a rook there.');
    expect(whiteView.moves).toEqual([{ side: 'white', from: 'd1', to: 'd4', requested: 'd6', piece: 'queen', captureSquare: 'd4', capturedType: 'rook' }]);
    const blackView = (await call(server.url, room, { token: black.token })).body;
    expect(blackView).not.toHaveProperty('move');
    expect(blackView.notice).toBe('');
    expect(blackView.moves).toEqual([{ side: 'white', from: null, to: 'd4', captureSquare: 'd4', capturedType: 'rook' }]);
    expect(blackView.captureGlimpse).toBe('4,3');
    expect(blackView.visible).not.toContain('4,3');
    expect(blackView.board[4][3]).toEqual({ side: 'white', type: 'queen' });

    expect((await call(server.url, `${room}/action`, {
      method: 'POST', token: black.token, body: { type: 'move', from: [0, 7], to: [0, 6] },
    })).status).toBe(200);
    const afterReply = (await call(server.url, room, { token: black.token })).body;
    expect(afterReply.captureGlimpse).toBeNull();
    expect(afterReply.board[4][3]).toBeNull();
    expect(afterReply.moves[0]).toEqual(blackView.moves[0]);
  });

  it('keeps expansion out until the pool refills and preserves historical move coordinates', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const act = async (token: string, body: unknown) => {
      expect((await call(server.url, `${room}/action`, { method: 'POST', token, body })).status).toBe(200);
    };
    const view = (token: string) => call(server.url, room, { token });
    expect((await call(server.url, `${room}/action`, { method: 'POST', token: guest.token, body: { type: 'setup', interval: 6 } })).status).toBe(400);
    await act(host.token, { type: 'setup', interval: 6 });
    const { draft, moves } = (await view(white.token)).body;
    expect(moves).toEqual([]);
    const banned = (draft as string[]).filter(id => id !== 'recon' && id !== 'expand').slice(0, 2);
    await act(white.token, { type: 'ban', id: banned[0] });
    await act(black.token, { type: 'ban', id: banned[1] });
    const triggerOffer = async (completedMoves: number, body: unknown) => {
      // Advance the reward counter without replaying a full game, and leave the shuffled catalog in order.
      await db.query(`UPDATE games SET snapshot = jsonb_set(snapshot, '{counts,white}', to_jsonb($2::int)) WHERE id = $1`, [host.id, completedMoves]);
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
      try {
        await act(black.token, body);
      } finally {
        random.mockRestore();
      }
      const next = (await view(white.token)).body;
      expect(next.phase).toBe('choice');
      return next.offered;
    };
    await act(white.token, { type: 'move', from: [6, 4], to: [4, 4] });
    expect(await triggerOffer(6, { type: 'move', from: [1, 3], to: [3, 3] })).toEqual(['recon', 'expand']);
    const firstMoves = [
      { side: 'white', from: 'e2', to: 'e4', piece: 'pawn' },
      { side: 'black', from: null, to: 'd5', piece: 'pawn' },
    ];
    expect((await view(white.token)).body.moves).toEqual(firstMoves);

    await act(white.token, { type: 'pick', id: 'expand' });
    expect((await view(black.token)).body).toMatchObject({ hand: [], opponentHandSize: 1 });
    await act(white.token, { type: 'power', id: 'expand' });
    expect((await view(white.token)).body.board).toHaveLength(10);
    await act(white.token, { type: 'move', from: [7, 1], to: [6, 1] });
    const usedPowers = powers.map(({ id }) => id).filter(id => id !== 'recon' && !banned.includes(id));
    await db.query(`UPDATE games SET snapshot = snapshot || $2::jsonb WHERE id = $1`, [host.id, JSON.stringify({ usedPowers })]);
    expect(await triggerOffer(12, { type: 'move', from: [2, 2], to: [4, 2] })).toEqual(['recon', 'expand']);
    expect((await view(white.token)).body.pendingResets).toBe(1);
    expect((await view(black.token)).body).toMatchObject({ pendingResets: 1, offered: [], targets: {} });
    await act(white.token, { type: 'pick', id: 'recon' });
    await act(white.token, { type: 'move', from: [8, 1], to: [8, 0] });
    const third = await triggerOffer(18, { type: 'move', from: [2, 8], to: [3, 8] });
    expect(third).toContain('expand');
    expect(third).not.toContain('recon');
    await act(white.token, { type: 'pick', id: 'expand' });
    await act(white.token, { type: 'power', id: 'recon' });
    await act(white.token, { type: 'power', id: 'expand' });
    await act(white.token, { type: 'move', from: [9, 1], to: [11, 1] });
    const powerLog = [
      { type: 'pick', side: 'white', afterMove: 2 },
      { type: 'play', side: 'white', power: 'expand', afterMove: 2 },
      { type: 'pick', side: 'white', afterMove: 4 },
      { type: 'pick', side: 'white', afterMove: 6 },
      { type: 'play', side: 'white', power: 'recon', afterMove: 6 },
      { type: 'play', side: 'white', power: 'expand', afterMove: 6 },
    ];
    const whiteView = (await view(white.token)).body;
    const blackView = (await view(black.token)).body;
    expect(whiteView.board).toHaveLength(12);
    expect(blackView.board).toHaveLength(12);
    expect(whiteView.powerLog).toEqual(powerLog);
    expect(blackView.powerLog).toEqual(powerLog);
    expect(whiteView.moves.slice(0, 3)).toEqual([...firstMoves, { side: 'white', from: 'a2', to: 'a3', piece: 'pawn' }]);
    expect(blackView.moves[3]).toEqual({ side: 'black', from: 'b7', to: 'b5', piece: 'pawn' });
    expect(whiteView.moves[4]).toEqual({ side: 'white', from: 'a1', to: '-a1', piece: 'rook' });
    expect(whiteView.moves[6]).toEqual({ side: 'white', from: '-a1', to: '-a-2', piece: 'rook' });

    // Old events lack a record of what the opponent saw.
    await db.query(`UPDATE game_events SET payload = payload - 'opponentVisibility' WHERE game_id = $1 AND type = 'move' AND side = 'black'`, [host.id]);
    expect((await view(white.token)).body.moves[1]).toEqual({ side: 'black', from: null, to: null });
    expect((await view(black.token)).body.moves[1]).toEqual({ side: 'black', from: 'd7', to: 'd5', piece: 'pawn' });
    await db.query(`UPDATE game_events SET payload = payload - 'piece' WHERE game_id = $1 AND type = 'move' AND side = 'black'`, [host.id]);
    expect((await view(black.token)).body.moves[1]).toEqual({ side: 'black', from: 'd7', to: 'd5' });
  });

  it('requires a promotion choice, commits it once, and filters the log by destination visibility', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const board = Array.from({ length: 8 }, () => Array<{ side: string; type: string } | null>(8).fill(null));
    board[7][0] = { side: 'white', type: 'king' };
    board[1][2] = { side: 'white', type: 'pawn' };
    board[0][7] = { side: 'black', type: 'king' };
    await db.query(`UPDATE games SET snapshot = snapshot || $2::jsonb WHERE id = $1`, [host.id, JSON.stringify({ board, phase: 'playing' })]);
    const act = (promotion?: string) => call(server.url, `${room}/action`, {
      method: 'POST', token: white.token, body: { type: 'move', from: [1, 2], to: [0, 2], promotion },
    });
    expect((await act()).status).toBe(422);
    expect((await act('king')).status).toBe(400);
    expect((await call(server.url, room, { token: white.token })).body.moves).toEqual([]);
    expect((await act('rook')).status).toBe(200);
    const view = (await call(server.url, room, { token: white.token })).body;
    expect(view.moves).toEqual([{ side: 'white', from: 'c7', to: 'c8', piece: 'pawn', promotion: 'rook' }]);
    expect(view.board[0][2]).toEqual({ side: 'white', type: 'rook' });
    expect((await call(server.url, room, { token: black.token })).body.moves).toEqual([{ side: 'white', from: null, to: null }]);
  });

  it('replays trusted old moves for an automatic draw and discloses an incomplete history instead of guessing', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const act = async (token: string, body: unknown) => {
      expect((await call(server.url, `${room}/action`, { method: 'POST', token, body })).status).toBe(200);
    };
    const view = async (token: string) => (await call(server.url, room, { token })).body;
    await act(host.token, { type: 'setup', interval: 6 });
    const { draft } = await view(white.token);
    await act(white.token, { type: 'ban', id: draft[0] });
    await act(black.token, { type: 'ban', id: draft[1] });
    const cycle = [[[7,6],[5,5]], [[0,6],[2,5]], [[5,5],[7,6]], [[2,5],[0,6]]];
    for (let i = 0; i < 7; i++) {
      const [from, to] = cycle[i % 4];
      await act(i % 2 ? black.token : white.token, { type: 'move', from, to });
    }
    await db.query(`UPDATE game_events SET payload = payload - 'piece' WHERE game_id = $1 AND type = 'move'`, [host.id]);
    expect((await view(white.token)).moves[0]).toEqual({ side: 'white', from: 'g1', to: 'f3', piece: 'knight' });
    expect((await view(black.token)).moves[0]).toEqual({ side: 'white', from: null, to: null });
    await db.query(`UPDATE games SET snapshot = snapshot - 'history' WHERE id = $1`, [host.id]);
    expect(await view(white.token)).not.toHaveProperty('trackingFrom');
    const legacy = (await db.query(`UPDATE games SET snapshot = jsonb_set(snapshot - 'history', '{counts,white}', '5') WHERE id = $1 RETURNING snapshot, revision`, [host.id])).rows[0];
    const views = await Promise.all([view(white.token), view(black.token)]);
    for (const seat of views) expect(seat.trackingFrom).toBe(8);
    const migrated = (await db.query(`SELECT snapshot, revision FROM games WHERE id = $1`, [host.id])).rows[0];
    expect(migrated.snapshot.history.trackingFrom).toBe(8);
    expect(migrated.revision).toBe(legacy.revision + 1);
    legacy.snapshot.counts.white = 4;
    await db.query(`UPDATE games SET snapshot = $2 WHERE id = $1`, [host.id, legacy.snapshot]);
    await act(black.token, { type: 'move', from: [2, 5], to: [0, 6] });
    const result = await view(white.token);
    expect(result.moves).toHaveLength(8);
    expect(result.result).toEqual({ reason: 'threefold', winner: null });
    expect(result).not.toHaveProperty('history');
  });

  it('recovers piece types from a legacy Fischer Random game without exposing hidden moves', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const act = async (token: string, body: unknown) => {
      expect((await call(server.url, `${room}/action`, { method: 'POST', token, body })).status).toBe(200);
    };
    const view = async (token: string) => (await call(server.url, room, { token })).body;
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await act(host.token, { type: 'setup', interval: 6, variant: 'chess960' });
    } finally {
      random.mockRestore();
    }
    const { draft } = await view(white.token);
    await act(white.token, { type: 'ban', id: draft[0] });
    await act(black.token, { type: 'ban', id: draft[1] });
    await act(white.token, { type: 'move', from: [6, 4], to: [4, 4] });
    await act(black.token, { type: 'move', from: [1, 3], to: [3, 3] });
    await act(white.token, { type: 'move', from: [7, 3], to: [5, 4] });
    await db.query(`UPDATE game_events SET payload = payload - 'piece' WHERE game_id = $1 AND type = 'move'`, [host.id]);

    expect((await view(white.token)).moves).toEqual([
      { side: 'white', from: 'e2', to: 'e4', piece: 'pawn' },
      { side: 'black', from: null, to: 'd5', piece: 'pawn' },
      { side: 'white', from: 'd1', to: 'e3', piece: 'knight' },
    ]);
    expect((await view(black.token)).moves[0]).toEqual({ side: 'white', from: null, to: null });
  });

  it('restores used cards from committed events and repairs a legacy pending offer', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const white = host.side === 'white' ? host : guest;
    const act = (body: unknown) => call(server.url, `${room}/action`, { method: 'POST', token: white.token, body });
    await db.query(`UPDATE games SET snapshot = snapshot || '{"phase":"choice","offered":["recon","scout"]}'::jsonb WHERE id = $1`, [host.id]);
    expect((await act({ type: 'pick', id: 'recon' })).status).toBe(200);
    await db.query(`UPDATE games SET snapshot = (snapshot - 'usedPowers') || '{"phase":"choice","offered":["recon","scout"]}'::jsonb WHERE id = $1`, [host.id]);
    const legacy = (await call(server.url, room, { token: white.token })).body;
    expect(legacy.offered).toEqual(['scout', 'expand']);
    expect((await act({ type: 'pick', id: 'recon' })).status).toBe(400);
    expect((await act({ type: 'pick', id: 'scout' })).status).toBe(200);
    const { rows } = await db.query(`SELECT snapshot->'usedPowers' AS used FROM games WHERE id = $1`, [host.id]);
    expect(rows[0].used).toEqual(['recon', 'scout']);
  });

  it('logs picks without naming the card, and names played cards for both players without exposing targets or results', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const view = async (token: string) => (await call(server.url, room, { token })).body;
    const act = (token: string, body: unknown) => call(server.url, `${room}/action`, { method: 'POST', token, body });
    await db.query(`UPDATE games SET snapshot = snapshot || '{"phase":"choice","offered":["radar","scout"]}'::jsonb WHERE id = $1`, [host.id]);

    expect(await view(black.token)).toMatchObject({ powerLog: [], offered: [], targets: {} });
    expect((await act(white.token, { type: 'power', id: 'radar', target: '0' })).status).toBe(400);
    expect((await act(white.token, { type: 'pick', id: 'radar' })).status).toBe(200);
    const picked = [{ type: 'pick', side: 'white', afterMove: 0 }];
    expect(await view(white.token)).toMatchObject({ powerLog: picked, hand: ['radar'] });
    const hidden = await view(black.token);
    expect(hidden).toMatchObject({ powerLog: picked, hand: [], opponentHandSize: 1 });
    expect(JSON.stringify(hidden.powerLog)).not.toContain('radar');

    expect((await act(white.token, { type: 'power', id: 'radar', target: 'invalid' })).status).toBe(400);
    expect((await view(white.token)).powerLog).toEqual(picked);
    expect((await act(white.token, { type: 'power', id: 'radar', target: '0' })).status).toBe(200);
    const powerLog = [...picked, { type: 'play', side: 'white', power: 'radar', afterMove: 0 }];
    expect((await view(white.token)).powerLog).toEqual(powerLog);
    const opponent = await view(black.token);
    expect(opponent).toMatchObject({ powerLog, opponentHandSize: 0, notice: '', moves: [] });

    expect((await act(white.token, { type: 'move', from: [6, 4], to: [4, 4] })).status).toBe(200);
    expect(await view(white.token)).toMatchObject({ powerLog, moves: [{ side: 'white', from: 'e2', to: 'e4' }] });
  });

  it('shares reactions between seats and enforces a per-seat cooldown across server instances', async () => {
    const first = await startInstance();
    const second = await startInstance();
    const host = (await call(first.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(second.url, `${room}/join`, { method: 'POST' })).body;
    const act = (base: string, token: string, body: unknown) => call(base, `${room}/action`, { method: 'POST', token, body });
    const react = (base: string, token: string, emoji: string) => act(base, token, { type: 'react', emoji });
    const view = async (base: string, token: string) => (await call(base, room, { token })).body;
    expect((await react(first.url, host.token, '👏')).status).toBe(409);
    await db.query(`UPDATE games SET snapshot = snapshot || '{"phase":"playing"}'::jsonb WHERE id = $1`, [host.id]);
    expect((await react(first.url, 'invalid', '👏')).status).toBe(401);
    expect((await react(first.url, host.token, 'arbitrary text')).status).toBe(400);

    const race = await Promise.all([react(first.url, host.token, '👏'), react(second.url, host.token, '👏')]);
    expect(race.map(response => response.status).sort()).toEqual([200, 429]);
    expect(await view(first.url, host.token)).toMatchObject({ opponentReaction: null, turn: 'white', moves: [] });
    expect(await view(second.url, guest.token)).toMatchObject({
      opponentReaction: { emoji: '👏', sentAt: expect.any(Number) }, turn: 'white', moves: [],
    });
    expect((await react(second.url, guest.token, '👍')).status).toBe(200);
    expect((await view(first.url, host.token)).opponentReaction.emoji).toBe('👍');

    await db.query("UPDATE game_seats SET reaction_sent_at = now() - interval '2 seconds' WHERE game_id = $1 AND side = $2", [host.id, host.side]);
    expect((await react(second.url, host.token, '🤔')).status).toBe(429);
    await db.query("UPDATE game_seats SET reaction_sent_at = now() - interval '4 seconds' WHERE game_id = $1 AND side = $2", [host.id, host.side]);
    expect((await view(second.url, guest.token)).opponentReaction.emoji).toBe('👏');
    expect((await react(first.url, host.token, '🤔')).status).toBe(200);
    expect((await view(second.url, guest.token)).opponentReaction.emoji).toBe('🤔');
    await db.query("UPDATE game_seats SET reaction_sent_at = now() - interval '7 seconds' WHERE game_id = $1 AND side = $2", [host.id, host.side]);
    expect((await view(second.url, guest.token)).opponentReaction).toBeNull();
    expect((await act(first.url, host.token, { type: 'concede' })).status).toBe(200);
    expect((await react(second.url, guest.token, '👏')).status).toBe(409);
    expect((await view(first.url, host.token)).opponentReaction).toBeNull();
  });

  it.each([true, false])('requires a draw response (accept: %s) before the recipient can move', async accept => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const guest = (await call(server.url, `${room}/join`, { method: 'POST' })).body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const act = (token: string, body: unknown) => call(server.url, `${room}/action`, { method: 'POST', token, body });
    const view = async (token: string) => (await call(server.url, room, { token })).body;
    const move = { type: 'move', from: [1, 4], to: [3, 4] };
    await db.query(`UPDATE games SET snapshot = snapshot || '{"phase":"playing"}'::jsonb WHERE id = $1`, [host.id]);
    expect((await act(white.token, { type: 'offer-draw' })).status).toBe(400);
    await db.query(`UPDATE games SET snapshot = snapshot || '{"counts":{"white":18,"black":18},"rewarded":{"white":18,"black":18}}'::jsonb WHERE id = $1`, [host.id]);
    expect((await act(white.token, { type: 'offer-draw' })).status).toBe(200);
    expect((await act(white.token, { type: 'respond-draw', accept: true })).status).toBe(400);
    expect((await act(white.token, { type: 'move', from: [6, 4], to: [4, 4] })).status).toBe(200);
    expect(await view(black.token)).toMatchObject({ turn: 'black', drawOffer: 'white', options: {} });
    expect((await act(black.token, move)).status).toBe(400);
    expect((await act(black.token, { type: 'respond-draw', accept })).status).toBe(200);
    expect((await act(black.token, { type: 'respond-draw', accept })).status).toBe(400);
    if (accept) {
      expect(await view(white.token)).toMatchObject({ phase: 'over', drawOffer: null, result: { winner: null, reason: 'agreement' } });
      expect((await act(black.token, move)).status).toBe(400);
    } else {
      expect((await act(black.token, move)).status).toBe(200);
      expect((await act(black.token, { type: 'concede' })).status).toBe(200);
      expect(await view(white.token)).toMatchObject({ phase: 'over', drawOffer: null, result: { winner: 'white', reason: 'concession' } });
    }
  });

  it('serializes racing joins and moves, and rejected actions change nothing', async () => {
    const server = await startInstance();
    const host = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const room = `/api/rooms/${host.id}`;
    const joins = await Promise.all(Array.from({ length: 6 }, () => call(server.url, `${room}/join`, { method: 'POST' })));
    expect(joins.map(join => join.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    const guest = joins.find(join => join.status === 200)!.body;
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    expect((await call(server.url, room, { token: 'not-a-seat' })).status).toBe(401);
    expect((await call(server.url, `${room}/action`, { method: 'POST', token: 'not-a-seat', body: { type: 'setup', interval: 6 } })).status).toBe(401);

    await call(server.url, `${room}/action`, { method: 'POST', token: host.token, body: { type: 'setup', interval: 6 } });
    const draft: string[] = (await call(server.url, room, { token: white.token })).body.draft;
    await call(server.url, `${room}/action`, { method: 'POST', token: white.token, body: { type: 'ban', id: draft[0] } });
    await call(server.url, `${room}/action`, { method: 'POST', token: black.token, body: { type: 'ban', id: draft[1] } });

    const before = (await db.query('SELECT snapshot, revision FROM games WHERE id = $1', [host.id])).rows[0];
    const rejected: [string, unknown][] = [
      [black.token, { type: 'move', from: [1, 0], to: [2, 0] }],
      [white.token, { type: 'move', from: [6, 4], to: [3, 4] }],
      [white.token, { type: 'warp' }],
      [white.token, null],
    ];
    for (const [token, body] of rejected) {
      expect((await call(server.url, `${room}/action`, { method: 'POST', token, body })).status).toBe(400);
    }
    const unchanged = (await db.query('SELECT snapshot, revision FROM games WHERE id = $1', [host.id])).rows[0];
    expect(unchanged).toEqual(before);

    const moves = await Promise.all([
      call(server.url, `${room}/action`, { method: 'POST', token: white.token, body: { type: 'move', from: [6, 4], to: [4, 4] } }),
      call(server.url, `${room}/action`, { method: 'POST', token: white.token, body: { type: 'move', from: [6, 3], to: [4, 3] } }),
    ]);
    expect(moves.map(move => move.status).sort()).toEqual([200, 400]);
    const after = (await db.query(`SELECT revision, (SELECT count(*)::int FROM game_events WHERE game_id = $1 AND type = 'move') AS moves FROM games WHERE id = $1`, [host.id])).rows[0];
    expect(after).toEqual({ revision: before.revision + 1, moves: 1 });
  });

  it.each([true, false])('only the opponent can respond to a finished-game rematch (accept: %s)', async accept => {
    const a = await startInstance(), b = await startInstance();
    const { body: host } = await call(a.url, '/api/rooms', { method: 'POST' });
    const room = `/api/rooms/${host.id}`;
    const { body: guest } = await call(b.url, `${room}/join`, { method: 'POST' });
    const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
    const view = (token: string) => call(b.url, room, { token });
    const act = (token: string, body: unknown, base = a.url) => call(base, `${room}/action`, { method: 'POST', token, body });
    const offer = { type: 'offer-rematch' };
    const response = { type: 'respond-rematch', accept };
    expect((await act(host.token, offer)).status).toBe(409);
    const settings = { interval: 8, fogOfWar: false, initiativeEnabled: false, variant: 'chess960' };
    expect((await act(host.token, { type: 'setup', ...settings })).status).toBe(200);
    const { draft } = (await view(white.token)).body;
    expect((await act(white.token, { type: 'ban', id: draft[0] })).status).toBe(200);
    expect((await act(black.token, { type: 'ban', id: draft[1] })).status).toBe(200);
    expect((await act(black.token, { type: 'concede' })).status).toBe(200);
    // The button doesn't depend on the opponent being connected right now.
    await db.query(`UPDATE game_seats SET last_seen_at = now() - interval '10 minutes' WHERE game_id = $1 AND side = 'black'`, [host.id]);

    const finished = (await view(white.token)).body;
    expect(finished).toMatchObject({ phase: 'over', online: false, rematch: { status: 'available' } });
    expect((await act(white.token, offer)).status).toBe(200);
    expect((await act(black.token, offer)).status).toBe(409);
    expect((await act(white.token, response)).status).toBe(409);
    expect((await act('not-a-seat', response)).status).toBe(401);
    expect((await view(black.token)).body.rematch).toEqual({ status: 'offered', by: 'white' });

    const replies = await Promise.all([act(black.token, response), act(black.token, response, b.url)]);
    expect(replies.map(reply => reply.status).sort()).toEqual([200, 409]);
    const { body: original } = await view(white.token);
    expect(original).toMatchObject({ phase: 'over', result: finished.result, moves: finished.moves });
    expect((await view(black.token)).body.rematch).toEqual(original.rematch);
    if (accept) {
      expect(original.rematch).toMatchObject({ status: 'accepted' });
      expect(original.rematch.id).not.toBe(host.id);
      const next = `/api/rooms/${original.rematch.id}`;
      expect((await call(a.url, next, { token: host.token })).body).toMatchObject({
        ...settings, phase: 'ban', host: true, side: host.side === 'white' ? 'black' : 'white', joined: true,
        moves: [], banned: [], result: null, rematch: null,
      });
      expect((await call(b.url, next, { token: guest.token })).body).toMatchObject({
        phase: 'ban', host: false, side: host.side, joined: true,
      });
      expect((await call(b.url, `${next}/join`, { method: 'POST' })).status).toBe(409);
    } else {
      expect(original.rematch).toEqual({ status: 'declined', by: 'white' });
      expect((await act(black.token, offer)).status).toBe(409);
    }
  });

  it('expires inactive unfinished games but keeps finished games and their history', async () => {
    const server = await startInstance();
    const stale = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    await call(server.url, `/api/rooms/${stale.id}/join`, { method: 'POST' });
    const finished = (await call(server.url, '/api/rooms', { method: 'POST' })).body;
    const guest = (await call(server.url, `/api/rooms/${finished.id}/join`, { method: 'POST' })).body;
    const [white, black] = finished.side === 'white' ? [finished, guest] : [guest, finished];
    const act = (token: string, body: unknown) => call(server.url, `/api/rooms/${finished.id}/action`, { method: 'POST', token, body });
    await act(finished.token, { type: 'setup', interval: 6 });
    const draft: string[] = (await call(server.url, `/api/rooms/${finished.id}`, { token: finished.token })).body.draft;
    await act(white.token, { type: 'ban', id: draft[0] });
    await act(black.token, { type: 'ban', id: draft[1] });
    await act(white.token, { type: 'move', from: [6, 5], to: [5, 5] });
    await act(black.token, { type: 'move', from: [1, 4], to: [3, 4] });
    await act(white.token, { type: 'move', from: [6, 6], to: [4, 6] });
    await act(black.token, { type: 'move', from: [0, 3], to: [4, 7] });
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: white.token })).body.phase).toBe('over');

    await db.query(`UPDATE games SET last_activity_at = now() - interval '25 hours' WHERE id = ANY($1)`, [[stale.id, finished.id]]);
    expect((await call(server.url, `/api/rooms/${stale.id}`, { token: stale.token })).status).toBe(404);
    expect((await call(server.url, `/api/rooms/${stale.id}/join`, { method: 'POST' })).status).toBe(404);
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: white.token })).status).toBe(200);

    await db.query(`UPDATE game_seats SET last_seen_at = now() - interval '25 hours' WHERE game_id = $1 AND side = 'black'`, [finished.id]);
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: black.token })).status).toBe(401);

    const removed = await new GameStore(db).cleanup(1);
    expect(removed.games).toBeGreaterThanOrEqual(1);
    expect(removed.seats).toBeGreaterThanOrEqual(1);
    const games = await db.query('SELECT id, status, result FROM games WHERE id = ANY($1)', [[stale.id, finished.id]]);
    expect(games.rows).toEqual([{ id: finished.id, status: 'finished', result: { winner: 'black', reason: 'checkmate' } }]);
    const history = await db.query('SELECT type FROM game_events WHERE game_id = $1 ORDER BY seq', [finished.id]);
    expect(history.rows.at(-1)).toEqual({ type: 'finished' });
    const seats = await db.query('SELECT side FROM game_seats WHERE game_id = $1', [finished.id]);
    expect(seats.rows).toEqual([{ side: 'white' }]);
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: white.token })).body.joined).toBe(true);
    expect((await call(server.url, `/api/rooms/${finished.id}`, { token: white.token })).body.rematch).toBeNull();
    expect((await call(server.url, `/api/rooms/${finished.id}/join`, { method: 'POST' })).status).toBe(409);
  });

  it('rate-limits room creation and joining', async () => {
    const server = await startInstance({ limiter: new RateLimiter(2, 60000) });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await call(server.url, '/api/rooms', { method: 'POST' })).status);
    expect(statuses).toEqual([201, 201, 429]);
  });

  describe('accounts', () => {
    const origin = 'http://localhost:3000';
    let idp: FakeIdp;
    let app: Instance;
    const user = { name: 'night_gambit_test_app', password: `pw-${Date.now()}'"` };
    const discordKeys = generateKeyPairSync('ed25519');

    beforeAll(async () => {
      idp = await startFakeIdp();
      await ensureAppRole(db, user.name, user.password);
      app = await startInstance({
        user, authLimiter: new RateLimiter(120, 60_000), auth: { publicUrl: new URL(origin), providers: [idp.provider] },
        discordKey: discordPublicKey(discordKeys.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex')),
      });
    });
    afterAll(() => idp.close());

    const cookieHeader = (response: Response) => response.headers.getSetCookie().map(value => value.split(';')[0]).filter(value => !value.endsWith('=')).join('; ');
    const get = (path: string, cookie = '') => fetch(app.url + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
    const send = async (cookie: string, path: string, method: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(app.url + path, {
        method, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
        headers: { cookie, origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      });
      return { status: response.status, body: await response.json(), response };
    };
    const session = async (cookie: string) => (await (await get('/api/auth/session', cookie)).json());

    async function signIn(subject: string, game = '') {
      const login = await get(`/api/auth/discord/login${game ? `?game=${game}` : ''}`);
      expect(login.status).toBe(302);
      const params = idp.approve(login.headers.get('location')!, subject);
      const callback = await get(`/api/auth/discord/callback?${params}`, cookieHeader(login));
      return { callback, cookie: cookieHeader(callback) };
    }

    it('signs in with OpenID Connect, asks for a unique username once and recognizes the player on return', async () => {
      expect(await session('')).toEqual({ providers: [{ id: 'discord', name: 'Discord' }], user: null });
      const first = await signIn('subject-1', 'abc_123');
      expect(first.callback.headers.get('location')).toBe('/?game=abc_123');
      const attributes = first.callback.headers.getSetCookie().find(value => value.startsWith('pp_session='))!;
      expect(attributes).toMatch(/HttpOnly/);
      expect(attributes).toMatch(/SameSite=Lax/);
      expect(await session(first.cookie)).toMatchObject({ user: { username: null } });

      for (const username of ['abcde', 'has space', 'a@b.example', '_x_y_z_', 7, null]) {
        expect((await send(first.cookie, '/api/auth/username', 'POST', { username })).status).toBe(400);
      }
      expect(await send(first.cookie, '/api/auth/username', 'POST', { username: 'Rook_Fan' })).toMatchObject({ status: 200, body: { user: { username: 'Rook_Fan' } } });
      expect((await send(first.cookie, '/api/auth/username', 'POST', { username: 'Another' })).status).toBe(409);

      const second = await signIn('subject-2');
      expect(await send(second.cookie, '/api/auth/username', 'POST', { username: 'rook_FAN' })).toMatchObject({ status: 409, body: { error: 'That username is taken.' } });
      expect((await send(second.cookie, '/api/auth/username', 'POST', { username: 'Knight-2' })).status).toBe(200);

      expect(await send(first.cookie, '/api/auth/logout', 'POST')).toMatchObject({ status: 200 });
      expect(await session(first.cookie)).toMatchObject({ user: null });
      const returning = await signIn('subject-1');
      expect(await session(returning.cookie)).toMatchObject({ user: { username: 'Rook_Fan' } });
      expect((await db.query("SELECT count(*)::int AS count FROM user_identities WHERE subject = 'subject-1'")).rows[0].count).toBe(1);
    });

    it('refuses offensive usernames without claiming them and enforces the length limits in the database', async () => {
      const { cookie } = await signIn('subject-policy');
      for (const username of ['fuck_you_99', 'Big_Ass_Lord', 'sh1tposter', 'Hitler_Fan', 'xX-kys-Xx', 'f_u_c_k_chess']) {
        expect(await send(cookie, '/api/auth/username', 'POST', { username })).toMatchObject({ status: 422, body: { error: 'That username isn’t available. Try a different one.' } });
      }
      expect(await session(cookie)).toMatchObject({ user: { username: null } });
      expect((await send(cookie, '/api/auth/username', 'POST', { username: 'Scunthorpe_Rook' })).status).toBe(200);

      const insert = (username: string) => db.query('INSERT INTO users (id, username) VALUES (gen_random_uuid(), $1)', [username]);
      await expect(insert('abcde')).rejects.toMatchObject({ code: '23514' });
      await expect(insert('a'.repeat(33))).rejects.toMatchObject({ code: '23514' });
      await insert('abcdef');
      await insert('b'.repeat(32));
      await db.query("DELETE FROM users WHERE username IN ('abcdef', $1)", ['b'.repeat(32)]);
    });

    it('defaults to a pawn and keeps the chosen piece across sign-ins and game views', async () => {
      const { cookie } = await signIn('subject-avatar');
      const set = (avatar: unknown) => send(cookie, '/api/auth/avatar', 'POST', { avatar });
      expect((await set('rook')).status).toBe(409);
      await send(cookie, '/api/auth/username', 'POST', { username: 'Piece_Fan' });
      expect((await call(app.url, '/api/profile', { cookie })).body.avatar).toBe('pawn');
      const host = (await call(app.url, '/api/rooms', { method: 'POST', cookie })).body;
      const guest = (await call(app.url, `/api/rooms/${host.id}/join`, { method: 'POST' })).body;
      for (const avatar of ['king', 'queen', 'rook', 'bishop', 'pawn', 'knight']) {
        expect(await set(avatar)).toMatchObject({ status: 200, body: { avatar } });
        const view = await call(app.url, `/api/rooms/${host.id}`, { token: guest.token });
        expect(view.body.players[host.side].avatar).toBe(avatar);
      }
      for (const invalid of ['white-knight', 'dragon', null, ['rook']]) {
        expect((await set(invalid)).status).toBe(400);
      }
      await send(cookie, '/api/auth/logout', 'POST');
      expect((await set('queen')).status).toBe(401);
      const returning = await signIn('subject-avatar');
      expect((await call(app.url, '/api/profile', { cookie: returning.cookie })).body.avatar).toBe('knight');
    });

    it('stores only the provider subject, username, avatar piece, rating totals and hashed session tokens', async () => {
      const { rows } = await db.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name IN ('users', 'user_identities', 'user_sessions', 'game_challenges') ORDER BY table_name, column_name`,
      );
      const columns: Record<string, string[]> = {};
      for (const row of rows) (columns[row.table_name] ??= []).push(row.column_name);
      expect(columns).toEqual({
        game_challenges: ['created_at', 'expires_at', 'game_id', 'host_side', 'host_subject', 'id', 'opponent_side', 'opponent_subject', 'status'],
        user_identities: ['provider', 'subject', 'user_id'],
        user_sessions: ['expires_at', 'token_hash', 'user_id'],
        users: ['avatar', 'created_at', 'id', 'rated_games', 'rating', 'rating_peak', 'username'],
      });
      const { cookie } = await signIn('subject-hash');
      const token = cookie.split('=')[1];
      expect((await db.query('SELECT 1 FROM user_sessions WHERE token_hash = $1', [Buffer.from(token)])).rowCount).toBe(0);
    });

    it('rejects forged or cross-site sign-in callbacks and account changes', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      const login = await get('/api/auth/discord/login');
      const params = idp.approve(login.headers.get('location')!, 'subject-forged');
      const orphan = await get(`/api/auth/discord/callback?${params}`);
      expect(orphan.headers.get('location')).toBe('/?signin=failed');
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('not started in this browser'));
      logged.mockRestore();
      expect(orphan.headers.getSetCookie().some(value => value.startsWith('pp_session=') && !value.startsWith('pp_session=;'))).toBe(false);
      const cancelled = await get(`/api/auth/discord/callback?error=access_denied&state=${params.get('state')}`, cookieHeader(login));
      expect(cancelled.headers.get('location')).toBe('/?signin=cancelled');

      const { cookie } = await signIn('subject-origin');
      expect((await send(cookie, '/api/auth/username', 'POST', { username: 'Intruder' }, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await send(cookie, '/api/auth/avatar', 'POST', { avatar: 'rook' }, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await send(cookie, '/api/auth/account', 'DELETE', undefined, { origin: 'null' })).status).toBe(403);
      expect((await send('', '/api/auth/username', 'POST', { username: 'Nobody' })).status).toBe(401);
      expect((await get('/api/auth/nope/login')).status).toBe(404);
      expect(await session(cookie)).toMatchObject({ user: { username: null } });
    });

    it('deletes an account with its sign-in link and sessions, and limits sign-in attempts', async () => {
      const { cookie } = await signIn('subject-delete');
      await send(cookie, '/api/auth/username', 'POST', { username: 'Temporary' });
      expect((await send(cookie, '/api/auth/account', 'DELETE')).status).toBe(200);
      expect(await session(cookie)).toMatchObject({ user: null });
      expect((await db.query("SELECT 1 FROM user_identities WHERE subject = 'subject-delete'")).rowCount).toBe(0);
      expect((await db.query("SELECT 1 FROM users WHERE username = 'Temporary'")).rowCount).toBe(0);
      expect((await send(cookie, '/api/auth/account', 'DELETE')).status).toBe(401);
      const again = await signIn('subject-delete');
      expect(await session(again.cookie)).toMatchObject({ user: { username: null } });

      const limited = await startInstance({ authLimiter: new RateLimiter(1, 60_000), auth: { publicUrl: new URL(origin), providers: [idp.provider] } });
      const login = () => fetch(`${limited.url}/api/auth/discord/login`, { redirect: 'manual' });
      expect((await login()).headers.get('location')).toContain(`${idp.provider.issuer}/authorize?`);
      expect((await login()).headers.get('location')).toBe('/?signin=throttled');
    });

    it('lists games whose seats belong to the player, newest first, with opponents and player-first results', async () => {
      const named = async (subject: string, username: string) => {
        const { cookie } = await signIn(subject);
        expect((await send(cookie, '/api/auth/username', 'POST', { username })).status).toBe(200);
        return cookie;
      };
      const alice = await named('subject-history-a', 'Alice_Plays');
      const bob = await named('subject-history-b', 'Bob_Plays');
      const profile = (cookie: string, query = '') => call(app.url, `/api/profile${query}`, { cookie });
      type Seat = { id: string; token: string; side: string; cookie: string };
      const create = async (cookie = ''): Promise<Seat> => ({ ...(await call(app.url, '/api/rooms', { method: 'POST', cookie })).body, cookie });
      const join = async (id: string, cookie = ''): Promise<Seat> => ({ id, ...(await call(app.url, `/api/rooms/${id}/join`, { method: 'POST', cookie })).body, cookie });
      const look = (seat: Seat, cookie = seat.cookie) => call(app.url, `/api/rooms/${seat.id}`, { token: seat.token, cookie });
      // Each player acts with their own session, so seats keep their owners while the board is set up.
      async function begin(host: Seat, guest: Seat) {
        const act = (seat: Seat, body: unknown) => call(app.url, `/api/rooms/${seat.id}/action`, { method: 'POST', token: seat.token, cookie: seat.cookie, body });
        expect((await act(host, { type: 'setup', interval: 6 })).status).toBe(200);
        const { draft } = (await look(host)).body;
        const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
        expect((await act(white, { type: 'ban', id: draft[0] })).status).toBe(200);
        expect((await act(black, { type: 'ban', id: draft[1] })).status).toBe(200);
      }

      expect(await profile('')).toMatchObject({ status: 401 });
      expect(await profile(alice)).toEqual({
        status: 200,
        body: { username: 'Alice_Plays', avatar: 'pawn', rating: 1500, record: { played: 0, wins: 0, draws: 0, losses: 0 }, active: [], moreActive: false, games: [], next: null },
      });

      const won = await create(alice);
      const wonGuest = await join(won.id, bob);
      await begin(won, wonGuest);
      // Once the board is open, requests without a session leave the seats' owners in place.
      expect((await call(app.url, `/api/rooms/${won.id}/action`, { method: 'POST', token: wonGuest.token, body: { type: 'concede' } })).status).toBe(200);
      const drawn = await create();
      const drawnGuest = await join(drawn.id, alice);
      await begin(drawn, drawnGuest);
      await db.query(`UPDATE games SET status = 'finished', result = '{"winner": null, "reason": "agreement"}', finished_at = now() WHERE id = $1`, [drawn.id]);
      const waiting = await create(alice);
      // As for ratings, a seat follows sign-in until the board opens: opening it signed in claims it, signed out releases it.
      const claimed = await create();
      expect((await look(claimed, alice)).status).toBe(200);
      const released = await create(alice);
      expect((await look(released, '')).status).toBe(200);
      const active = await create(bob);
      const activeGuest = await join(active.id, alice);
      // An account holding both seats is linked once, by the host's seat.
      const solo = await create(alice);
      await join(solo.id, alice);

      const history = await profile(alice);
      expect(history.status).toBe(200);
      expect(history.body).toEqual({
        username: 'Alice_Plays',
        avatar: 'pawn',
        rating: 1500,
        record: { played: 2, wins: 1, draws: 1, losses: 0 },
        // Unfinished games are listed apart from the history, most recently played first.
        active: [
          { id: solo.id, side: solo.side, opponent: null, status: 'active', startedAt: expect.any(String), canDiscard: false },
          { id: active.id, side: activeGuest.side, opponent: 'Bob_Plays', status: 'active', startedAt: expect.any(String), canDiscard: false },
          { id: claimed.id, side: claimed.side, opponent: null, status: 'waiting', startedAt: expect.any(String), canDiscard: true },
          { id: waiting.id, side: waiting.side, opponent: null, status: 'waiting', startedAt: expect.any(String), canDiscard: true },
        ],
        moreActive: false,
        games: [
          { side: drawnGuest.side, opponent: null, result: { winner: null, reason: 'agreement' }, startedAt: expect.any(String) },
          { side: won.side, opponent: 'Bob_Plays', result: { winner: won.side, reason: 'concession' }, startedAt: expect.any(String) },
        ],
        next: null,
      });
      expect(history.body.active[0].startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
      expect((await profile(bob)).body).toMatchObject({
        record: { played: 1, wins: 0, draws: 0, losses: 1 },
        active: [{ id: active.id, opponent: 'Alice_Plays', status: 'active' }],
        games: [{ side: wonGuest.side, opponent: 'Alice_Plays', result: { winner: won.side, reason: 'concession' } }],
      });

      // Activity, not start time, orders active games; the list is capped and says when it is.
      await db.query(`UPDATE games SET last_activity_at = now() WHERE id = $1`, [waiting.id]);
      const { rows: [{ id: aliceId }] } = await db.query<{ id: string }>(`SELECT id FROM users WHERE username = 'Alice_Plays'`);
      expect(await new GameStore(db).activeGames(aliceId, 2)).toEqual({
        games: [expect.objectContaining({ id: waiting.id }), expect.objectContaining({ id: solo.id })], more: true,
      });

      // Expired unfinished games drop out; finished games keep their links after seat cleanup.
      await db.query(`UPDATE games SET created_at = now() - interval '72 hours' WHERE id = $1`, [waiting.id]);
      await db.query(`UPDATE game_seats SET last_seen_at = now() - interval '25 hours' WHERE game_id = $1`, [won.id]);
      await new GameStore(db).cleanup();
      const cleaned = (await profile(alice)).body;
      expect(cleaned.active.map((game: { id: string }) => game.id)).toEqual([solo.id, active.id, claimed.id]);
      expect(cleaned.games).toHaveLength(2);

      // Deleting an account removes its links; the opponent keeps the games without the name.
      expect((await send(bob, '/api/auth/account', 'DELETE')).status).toBe(200);
      const afterDelete = (await profile(alice)).body;
      expect(afterDelete.active[1]).toMatchObject({ id: active.id, opponent: null });
      expect(afterDelete.games.at(-1)).toMatchObject({ opponent: null, result: { winner: won.side } });
      expect((await profile(bob)).status).toBe(401);
    });

    it('expires empty invites at 72 hours and lets only their host discard them before a join', async () => {
      const { cookie: host } = await signIn('subject-discard-host');
      const { cookie: other } = await signIn('subject-discard-other');
      await send(host, '/api/auth/username', 'POST', { username: 'Invite_Host' });
      await send(other, '/api/auth/username', 'POST', { username: 'Other_Player' });
      const create = async () => (await call(app.url, '/api/rooms', { method: 'POST', cookie: host })).body;
      const room = (id: string) => `/api/rooms/${id}`;
      const join = (id: string) => call(app.url, `${room(id)}/join`, { method: 'POST', cookie: other });
      const discard = (id: string, cookie?: string) => call(app.url, room(id), { method: 'DELETE', cookie });
      const profile = async () => (await call(app.url, '/api/profile', { cookie: host })).body.active;

      const waiting = await create();
      const expired = await create();
      const removable = await create();
      await db.query(`UPDATE games SET created_at = now() - interval '71 hours', last_activity_at = now() - interval '25 hours' WHERE id = $1`, [waiting.id]);
      await db.query(`UPDATE game_seats SET last_seen_at = now() - interval '25 hours' WHERE game_id = $1`, [waiting.id]);
      await db.query(`UPDATE games SET created_at = now() - interval '72 hours' WHERE id = $1`, [expired.id]);
      expect(await profile()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: waiting.id, canDiscard: true }),
        expect.objectContaining({ id: removable.id, canDiscard: true }),
      ]));
      expect(await profile()).not.toContainEqual(expect.objectContaining({ id: expired.id }));
      expect((await call(app.url, room(expired.id), { token: expired.token, cookie: host })).status).toBe(404);
      expect((await call(app.url, `${room(expired.id)}/action`, {
        method: 'POST', token: expired.token, cookie: host, body: { type: 'setup', interval: 6 },
      })).status).toBe(404);
      expect((await join(expired.id)).status).toBe(404);
      await new GameStore(db).cleanup();
      expect((await db.query('SELECT 1 FROM games WHERE id = $1', [expired.id])).rowCount).toBe(0);
      expect((await join(waiting.id)).status).toBe(200);
      expect((await call(app.url, room(waiting.id), { token: waiting.token, cookie: host })).status).toBe(200);
      expect((await discard(waiting.id, host)).status).toBe(409);

      expect((await discard(removable.id)).status).toBe(401);
      expect((await discard(removable.id, other)).status).toBe(404);
      expect(await discard(removable.id, host)).toEqual({ status: 200, body: { ok: true } });
      expect((await join(removable.id)).status).toBe(404);
      expect(await profile()).toEqual([expect.objectContaining({ id: waiting.id, status: 'active', canDiscard: false })]);
    });

    it('pages through long histories by exact start time and game ID, and returns to the profile after sign-in', async () => {
      const login = await get('/api/auth/discord/login?to=profile');
      const params = idp.approve(login.headers.get('location')!, 'subject-history-pages');
      const callback = await get(`/api/auth/discord/callback?${params}`, cookieHeader(login));
      expect(callback.headers.get('location')).toBe('/profile');
      const cookie = cookieHeader(callback);
      await send(cookie, '/api/auth/username', 'POST', { username: 'Long_History' });
      const { rows: [{ id: userId }] } = await db.query<{ id: string }>(`SELECT id FROM users WHERE username = 'Long_History'`);
      // Pairs of games share a microsecond start time, so pages must split ties by game ID without losing precision.
      await db.query(
        `INSERT INTO games (id, snapshot, snapshot_version, status, result, created_at, finished_at)
         SELECT 'paged-' || lpad(n::text, 2, '0'), '{}', 1, 'finished', '{"winner": "white", "reason": "checkmate"}',
                timestamptz '2020-01-01 00:00:00.000001+00' + (n / 2) * interval '1 microsecond', now()
         FROM generate_series(1, 27) AS n`,
      );
      await db.query(`INSERT INTO game_players (game_id, side, user_id) SELECT id, 'white', $1 FROM games WHERE id LIKE 'paged-%'`, [userId]);
      const page = async (query = '') => (await call(app.url, `/api/profile${query}`, { cookie })).body;
      const first = await page();
      expect(first.record).toEqual({ played: 27, wins: 27, draws: 0, losses: 0 });
      expect(first.active).toEqual([]);
      expect(first.games).toHaveLength(25);
      // The 25th game, paged-03, shares its start time with paged-02, which must open the next page.
      expect(first.next).toBe('2020-01-01T00:00:00.000002Z~paged-03');
      const second = await page(`?before=${encodeURIComponent(first.next)}`);
      expect(second).not.toHaveProperty('record');
      expect(second).not.toHaveProperty('active');
      expect(second.next).toBeNull();
      const starts = [...first.games, ...second.games].map((game: { startedAt: string }) => game.startedAt);
      expect(starts).toHaveLength(27);
      expect(starts.slice(0, 3)).toEqual(['2020-01-01T00:00:00.000014Z', '2020-01-01T00:00:00.000014Z', '2020-01-01T00:00:00.000013Z']);
      expect(starts.at(-1)).toBe('2020-01-01T00:00:00.000001Z');
      const whole = await new GameStore(db).finishedGames(userId, undefined, 27);
      expect(whole.next).toBeNull();
      expect(whole.games.map(game => game.startedAt)).toEqual(starts);

      for (const before of ['nonsense', '2026-02-30T00:00:00.000000Z~paged-01', '2020-01-01T00:00:00Z~paged-01', '2020-01-01T00:00:00.000001Z~bad id']) {
        expect((await call(app.url, `/api/profile?before=${encodeURIComponent(before)}`, { cookie })).status).toBe(400);
      }
    });

    it('cleans up expired sessions and accounts that never chose a username', async () => {
      await db.query("INSERT INTO users (id, created_at) VALUES ('00000000-0000-4000-8000-000000000001', now() - interval '25 hours')");
      await db.query("INSERT INTO users (id, username, created_at) VALUES ('00000000-0000-4000-8000-000000000002', 'OldTimer', now() - interval '90 days')");
      await db.query(`INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ('\\x01', '00000000-0000-4000-8000-000000000002', now() - interval '1 minute')`);
      expect(await new AccountStore(db).cleanup()).toEqual({ sessions: 1, accounts: 1 });
      expect((await db.query("SELECT username FROM users WHERE id = '00000000-0000-4000-8000-000000000002'")).rows).toEqual([{ username: 'OldTimer' }]);
    });

    describe('ratings', () => {
      type Seat = { id?: string; token: string; side: 'white' | 'black' };
      const play = async (path: string, init: { cookie?: string; token?: string; body?: unknown; method?: string } = {}) => {
        const response = await fetch(app.url + path, {
          method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
          headers: {
            ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
            ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
        return { status: response.status, body: await response.json() };
      };
      async function profile(subject: string, username: string) {
        const { cookie } = await signIn(subject);
        expect((await send(cookie, '/api/auth/username', 'POST', { username })).status).toBe(200);
        return cookie;
      }
      async function openBoard(room: string, host: Seat, guest: Seat, cookies: Map<Seat, string>) {
        const [white, black] = host.side === 'white' ? [host, guest] : [guest, host];
        const act = (seat: Seat, body: unknown) => play(`${room}/action`, { token: seat.token, cookie: cookies.get(seat), body });
        expect((await act(host, { type: 'setup', interval: 6 })).status).toBe(200);
        const { draft } = (await play(room, { token: host.token, cookie: cookies.get(host) })).body;
        expect((await act(white, { type: 'ban', id: draft[0] })).status).toBe(200);
        expect((await act(black, { type: 'ban', id: draft[1] })).status).toBe(200);
        return { white, black };
      }

      it('rates a finished game between signed-in players with FIDE’s formula and records each change', async () => {
        const hostCookie = await profile('subject-rated-host', 'Rated_Host');
        const guestCookie = await profile('subject-rated-guest', 'Rated_Guest');
        const host: Seat = (await play('/api/rooms', { method: 'POST', cookie: hostCookie })).body;
        const room = `/api/rooms/${host.id}`;
        const guest: Seat = (await play(`${room}/join`, { method: 'POST' })).body;
        const before = (await play(room, { token: guest.token })).body;
        expect(before).toMatchObject({ rated: false, players: { [host.side]: { username: 'Rated_Host', rating: 1500 } } });
        expect(before.players[guest.side]).toBeUndefined();

        // The guest signs in before their ban, which links their seat.
        const { white, black } = await openBoard(room, host, guest, new Map([[host, hostCookie], [guest, guestCookie]]));
        const names = { white: white === host ? 'Rated_Host' : 'Rated_Guest', black: black === host ? 'Rated_Host' : 'Rated_Guest' };
        expect((await play(room, { token: guest.token })).body).toMatchObject({ phase: 'playing', rated: true });

        // Requests without a session after the board opens leave the seats linked.
        const moves: [Seat, number[], number[]][] = [[white, [6, 5], [5, 5]], [black, [1, 4], [3, 4]], [white, [6, 6], [4, 6]], [black, [0, 3], [4, 7]]];
        for (const [seat, from, to] of moves) expect((await play(`${room}/action`, { token: seat.token, body: { type: 'move', from, to } })).status).toBe(200);
        const finished = (await play(room, { token: white.token })).body;
        expect(finished).toMatchObject({ phase: 'over', result: { winner: 'black', reason: 'checkmate' }, rated: true });
        expect(finished.players).toEqual({
          white: { username: names.white, avatar: 'pawn', rating: 1480 },
          black: { username: names.black, avatar: 'pawn', rating: 1520 },
        });
        const cookies = { white: white === host ? hostCookie : guestCookie, black: black === host ? hostCookie : guestCookie };
        expect(await play('/api/profile', { cookie: cookies.white })).toMatchObject({ status: 200, body: { username: names.white, rating: 1480 } });
        expect(await play('/api/profile', { cookie: cookies.black })).toMatchObject({ status: 200, body: { username: names.black, rating: 1520 } });

        const history = await db.query(
          `SELECT r.side, u.username, r.score::float AS score, r.opponent_rating, r.expected_score::float AS expected, r.k_factor,
                  r.rating_before, r.rating_after, r.rated_at IS NOT NULL AS dated
           FROM rating_history r JOIN users u ON u.id = r.user_id WHERE r.game_id = $1 ORDER BY r.side DESC`,
          [host.id],
        );
        expect(history.rows).toEqual([
          { side: 'white', username: names.white, score: 0, opponent_rating: 1500, expected: 0.5, k_factor: 40, rating_before: 1500, rating_after: 1480, dated: true },
          { side: 'black', username: names.black, score: 1, opponent_rating: 1500, expected: 0.5, k_factor: 40, rating_before: 1500, rating_after: 1520, dated: true },
        ]);
        const totals = await db.query("SELECT username, rating, rating_peak, rated_games FROM users WHERE username IN ('Rated_Host', 'Rated_Guest') ORDER BY rating");
        expect(totals.rows).toEqual([
          { username: names.white, rating: 1480, rating_peak: 1500, rated_games: 1 },
          { username: names.black, rating: 1520, rating_peak: 1520, rated_games: 1 },
        ]);

        // Deleting an account removes its rating history; the opponent keeps theirs.
        expect((await send(guestCookie, '/api/auth/account', 'DELETE')).status).toBe(200);
        expect((await db.query('SELECT side FROM rating_history WHERE game_id = $1', [host.id])).rows).toEqual([{ side: host.side }]);
        expect(Object.keys((await play(room, { token: host.token })).body.players)).toEqual([host.side]);
      });

      it('follows sign-in until the board opens and leaves same-profile and unplayed games unrated', async () => {
        const first = await profile('subject-casual-1', 'Casual_One');
        const second = await profile('subject-casual-2', 'Casual_Two');
        const solo: Seat = (await play('/api/rooms', { method: 'POST', cookie: first })).body;
        const twin: Seat = (await play(`/api/rooms/${solo.id}/join`, { method: 'POST', cookie: first })).body;
        expect((await play(`/api/rooms/${solo.id}`, { token: twin.token, cookie: first })).body).toMatchObject({
          rated: false, players: { white: { username: 'Casual_One' }, black: { username: 'Casual_One' } },
        });

        const host: Seat = (await play('/api/rooms', { method: 'POST', cookie: first })).body;
        const room = `/api/rooms/${host.id}`;
        const guest: Seat = (await play(`${room}/join`, { method: 'POST', cookie: second })).body;
        expect((await play(room, { token: guest.token, cookie: second })).body.rated).toBe(true);
        const signedOut = (await play(room, { token: guest.token })).body;
        expect(signedOut.rated).toBe(false);
        expect(signedOut.players[guest.side]).toBeUndefined();
        expect((await play(room, { token: guest.token, cookie: second })).body.rated).toBe(true);

        const { white } = await openBoard(room, host, guest, new Map([[host, first], [guest, second]]));
        expect((await play(`${room}/action`, { token: white.token, body: { type: 'concede' } })).status).toBe(200);
        const over = (await play(room, { token: host.token })).body;
        expect(over).toMatchObject({ phase: 'over', result: { winner: 'black', reason: 'concession' }, rated: false });
        expect(over.players).toEqual({ [host.side]: { username: 'Casual_One', avatar: 'pawn', rating: 1500 }, [guest.side]: { username: 'Casual_Two', avatar: 'pawn', rating: 1500 } });
        expect((await db.query('SELECT 1 FROM rating_history WHERE game_id = $1', [host.id])).rowCount).toBe(0);
        const totals = await db.query("SELECT rating, rated_games FROM users WHERE username IN ('Casual_One', 'Casual_Two')");
        expect(totals.rows).toEqual([{ rating: 1500, rated_games: 0 }, { rating: 1500, rated_games: 0 }]);
      });
    });

    describe('Discord challenges', () => {
      const hostId = '100000000000000001', friendId = '100000000000000002', strangerId = '100000000000000003';
      const cookies = new Map<string, string>();
      const read = async (path: string, cookie = '') => {
        const response = await get(path, cookie);
        return { status: response.status, body: await response.json() };
      };
      const room = async (path: string, init: { token?: string; method?: string; cookie?: string } = {}) => {
        const response = await fetch(app.url + path, {
          method: init.method ?? 'GET',
          headers: { ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.cookie ? { cookie: init.cookie } : {}) },
        });
        return { status: response.status, body: await response.json() };
      };
      async function interaction(body: unknown, tamper = false) {
        const raw = JSON.stringify(body);
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = sign(null, Buffer.from(timestamp + raw), discordKeys.privateKey).toString('hex');
        const response = await fetch(`${app.url}/api/discord/interactions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp },
          body: tamper ? raw.replace('}', ',"x":1}') : raw,
        });
        return { status: response.status, body: await response.json() };
      }
      const command = (host: string, opponent: string) => ({
        type: 2, user: { id: host }, data: { name: 'challenge', options: [{ name: 'opponent', type: 6, value: opponent }] },
      });
      async function challenge(host = hostId, opponent = friendId) {
        const { status, body } = await interaction(command(host, opponent));
        expect(status).toBe(200);
        const link = new URL(body.data.components[0].components[0].url);
        expect(link.origin).toBe(origin);
        return link.searchParams.get('challenge')!;
      }
      const accept = (id: string, cookie: string) => send(cookie, `/api/challenges/${id}/accept`, 'POST');

      beforeAll(async () => {
        for (const [subject, username] of [[hostId, 'Challenger'], [friendId, 'Challenged'], [strangerId, 'Bystander']]) {
          const { cookie } = await signIn(subject);
          expect((await send(cookie, '/api/auth/username', 'POST', { username })).status).toBe(200);
          cookies.set(subject, cookie);
        }
      });

      it('answers only signed Discord requests and records just the two Discord user IDs', async () => {
        expect((await interaction({ type: 1 })).body).toEqual({ type: 1 });
        expect((await interaction({ type: 1 }, true)).status).toBe(401);
        expect((await fetch(`${app.url}/api/discord/interactions`, { method: 'POST', body: '{"type":1}' })).status).toBe(401);
        const self = await interaction(command(hostId, hostId));
        expect(self.body.data.flags).toBe(64);

        const id = await challenge();
        const { rows } = await db.query('SELECT host_subject, opponent_subject, game_id, status FROM game_challenges WHERE id = $1', [id]);
        expect(rows).toEqual([{ host_subject: hostId, opponent_subject: friendId, game_id: null, status: 'pending' }]);

        const login = await get(`/api/auth/discord/login?challenge=${id}`);
        const params = idp.approve(login.headers.get('location')!, friendId);
        expect((await get(`/api/auth/discord/callback?${params}`, cookieHeader(login))).headers.get('location')).toBe(`/?challenge=${id}`);
      });

      it('seats only the two challenged accounts, after an explicit accept, and keeps the open join link closed', async () => {
        const id = await challenge();
        expect((await read(`/api/challenges/${id}`)).status).toBe(401);
        expect((await read(`/api/challenges/${id}`, cookies.get(strangerId))).body).toMatchObject({ role: null });
        expect((await accept(id, cookies.get(strangerId)!)).status).toBe(403);
        expect((await read(`/api/challenges/${id}`, cookies.get(friendId))).body)
          .toEqual({ role: 'opponent', state: 'pending', hostJoined: false, opponentJoined: false, game: null });
        expect((await db.query('SELECT game_id FROM game_challenges WHERE id = $1', [id])).rows[0].game_id).toBeNull();

        const friend = (await accept(id, cookies.get(friendId)!)).body;
        expect((await room(`/api/rooms/${friend.id}`, { token: friend.token, cookie: cookies.get(friendId) })).body).toMatchObject({ challenge: true, joined: false });
        expect((await room(`/api/rooms/${friend.id}/join`, { method: 'POST' })).status).toBe(403);
        expect((await room(`/api/rooms/${friend.id}/join`, { method: 'POST', cookie: cookies.get(strangerId) })).status).toBe(403);
        expect((await read(`/api/challenges/${id}`, cookies.get(hostId))).body).toMatchObject({ role: 'host', opponentJoined: true, game: null });
        expect((await send(cookies.get(hostId)!, `/api/challenges/${id}`, 'DELETE')).status).toBe(409);

        const host = (await accept(id, cookies.get(hostId)!)).body;
        expect(host.id).toBe(friend.id);
        expect(host.side).not.toBe(friend.side);
        expect((await room(`/api/rooms/${host.id}`, { token: host.token, cookie: cookies.get(hostId) })).body)
          .toMatchObject({ joined: true, rated: true, players: { [host.side]: { username: 'Challenger' }, [friend.side]: { username: 'Challenged' } } });

        // Accepting again, for example from another browser, replaces that player's own seat credential.
        const again = (await accept(id, cookies.get(friendId)!)).body;
        expect(again).toMatchObject({ id: friend.id, side: friend.side });
        expect((await room(`/api/rooms/${friend.id}`, { token: friend.token, cookie: cookies.get(friendId) })).status).toBe(401);
        expect((await room(`/api/rooms/${friend.id}`, { token: again.token, cookie: cookies.get(friendId) })).status).toBe(200);
        expect((await read(`/api/challenges/${id}`, cookies.get(friendId))).body).toMatchObject({ state: 'accepted', game: friend.id });
      });

      it('serializes concurrent acceptances into one game with one seat each', async () => {
        const id = await challenge();
        const results = await Promise.all([accept(id, cookies.get(friendId)!), accept(id, cookies.get(hostId)!), accept(id, cookies.get(friendId)!)]);
        expect(results.map(result => result.status)).toEqual([200, 200, 200]);
        const [first, host, second] = results.map(result => result.body);
        expect(new Set([first.id, host.id, second.id]).size).toBe(1);
        expect(first.side).toBe(second.side);
        expect(host.side).not.toBe(first.side);
        expect((await db.query('SELECT count(*)::int AS seats FROM game_seats WHERE game_id = $1', [host.id])).rows[0].seats).toBe(2);
      });

      it('lets the challenger cancel until the opponent accepts and expires unanswered challenges', async () => {
        const cancelled = await challenge();
        const waiting = (await accept(cancelled, cookies.get(hostId)!)).body;
        expect((await send(cookies.get(friendId)!, `/api/challenges/${cancelled}`, 'DELETE')).status).toBe(403);
        expect((await send(cookies.get(hostId)!, `/api/challenges/${cancelled}`, 'DELETE')).status).toBe(200);
        expect((await db.query('SELECT 1 FROM games WHERE id = $1', [waiting.id])).rowCount).toBe(0);
        expect((await read(`/api/challenges/${cancelled}`, cookies.get(friendId))).body).toMatchObject({ state: 'cancelled' });
        expect((await accept(cancelled, cookies.get(friendId)!)).status).toBe(410);

        const unanswered = await challenge();
        const lonely = (await accept(unanswered, cookies.get(hostId)!)).body;
        const finished = await challenge();
        const played = [(await accept(finished, cookies.get(hostId)!)).body, (await accept(finished, cookies.get(friendId)!)).body];
        await db.query("UPDATE game_challenges SET expires_at = now() - interval '1 second' WHERE id = ANY($1)", [[unanswered, finished]]);
        expect((await read(`/api/challenges/${unanswered}`, cookies.get(friendId))).body).toMatchObject({ state: 'expired' });
        expect((await accept(unanswered, cookies.get(friendId)!)).status).toBe(410);

        expect(await new ChallengeStore(db, new GameStore(db)).cleanup()).toBe(2);
        expect((await db.query('SELECT 1 FROM games WHERE id = $1', [lonely.id])).rowCount).toBe(0);
        expect((await db.query('SELECT 1 FROM game_challenges WHERE id = ANY($1)', [[unanswered, finished]])).rowCount).toBe(0);
        expect((await room(`/api/rooms/${played[0].id}`, { token: played[0].token })).status).toBe(200);
        expect((await room(`/api/rooms/${played[0].id}/join`, { method: 'POST' })).status).toBe(409);
      });
    });
  });
});
