import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { timingSafeEqual, type KeyObject } from 'node:crypto';
import { GameStore, HttpError, type HistoryCursor, type ProfileResponse, type RoomAction } from './store';
import { AccountStore, SESSION_TTL_SECONDS } from './accounts';
import { OidcClient, OidcError, type AuthConfig } from './oidc';
import { isValidUsername, USERNAME_RULES } from '../src/username';
import { isUsernameAllowed } from './username-policy';
import { feedbackPage } from './feedback';
import { statisticsPeriods } from './power-statistics';
import { statisticsPage } from './statistics-page';
import { isReactionEmoji } from '../src/reactions';
import { isPieceType, isPromotion, type MoveInput, type Square } from '../src/game';
import { isPowerId } from '../src/powerups';
import { challengeIdPattern, type ChallengeStore } from './challenges';
import { handleInteraction, verifyDiscordRequest } from './discord';

const securityHeaders = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
// The game client is bundled same-origin; stats.liasis.dev serves the Umami analytics script and receives its events.
const appPageHeaders = {
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self' https://stats.liasis.dev", "connect-src 'self' https://stats.liasis.dev",
    "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "font-src 'self'", "object-src 'none'",
    "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
};
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const gameIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const historyCursorPattern = /^((\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.\d{6}Z)~([A-Za-z0-9_-]{1,64})$/;

const encodeCursor = (cursor: HistoryCursor) => `${cursor.startedAt}~${cursor.id}`;

function parseCursor(value: string): HistoryCursor {
  const [, startedAt, seconds, id] = historyCursorPattern.exec(value) ?? [];
  const time = startedAt ? Date.parse(startedAt) : NaN;
  // Date.parse rolls impossible dates such as February 30 forward; PostgreSQL would reject them.
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 19) !== seconds) throw new HttpError(400, 'Invalid history position.');
  return { startedAt, id };
}

function json(res: ServerResponse, status: number, body: unknown, cookies: string[] = []) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}), ...securityHeaders });
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string, cookies: string[] = []) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}), ...securityHeaders });
  res.end();
}

function readCookies(req: IncomingMessage): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of (req.headers.cookie || '').split(';')) {
    const separator = part.indexOf('=');
    const name = part.slice(0, separator).trim();
    if (separator > 0 && !jar.has(name)) jar.set(name, part.slice(separator + 1).trim());
  }
  return jar;
}

/** Cookie values are URL-safe tokens, so they need no escaping. */
function setCookie(name: string, value: string, options: { maxAge: number; path?: string; secure: boolean }): string {
  return `${name}=${value}; Path=${options.path ?? '/'}; Max-Age=${options.maxAge}; HttpOnly; SameSite=Lax${options.secure ? '; Secure' : ''}`;
}

async function readText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 16384) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const data = await readText(req);
  try {
    return JSON.parse(data || '{}');
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

function parseMove(value: unknown): MoveInput {
  const move = value as Record<string, unknown> | null;
  const isSquare = (square: unknown): square is Square => Array.isArray(square) && square.length === 2 && square.every(Number.isInteger);
  if (!move || !isSquare(move.from) || !isSquare(move.to) || (move.promotion !== undefined && !isPromotion(move.promotion))) {
    throw new HttpError(400, 'Invalid move.');
  }
  return { from: move.from, to: move.to, ...(move.promotion ? { promotion: move.promotion } : {}) };
}

function parseAction(value: unknown): RoomAction {
  const action = value as Record<string, unknown> | null;
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') throw new HttpError(400, 'Invalid action.');
  if (action.type === 'react' && isReactionEmoji(action.emoji)) return { type: 'react', emoji: action.emoji };
  if (action.type === 'concede' || action.type === 'offer-draw' || action.type === 'offer-rematch') return { type: action.type };
  if (action.type === 'respond-draw' && typeof action.accept === 'boolean') return { type: 'respond-draw', accept: action.accept };
  if (action.type === 'respond-rematch' && typeof action.accept === 'boolean') return { type: 'respond-rematch', accept: action.accept };
  if (action.type === 'setup' && typeof action.interval === 'number' && (action.fogOfWar === undefined || typeof action.fogOfWar === 'boolean') &&
      (action.initiativeEnabled === undefined || typeof action.initiativeEnabled === 'boolean') &&
      (action.variant === undefined || action.variant === 'standard' || action.variant === 'chess960')) {
    return { type: 'setup', interval: action.interval, fogOfWar: action.fogOfWar, initiativeEnabled: action.initiativeEnabled, ...(action.variant === undefined ? {} : { variant: action.variant }) };
  }
  if (action.type === 'ban' && isPowerId(action.id)) return { type: 'ban', id: action.id };
  if (action.type === 'pick' && isPowerId(action.id)) return { type: 'pick', id: action.id };
  if (action.type === 'power' && isPowerId(action.id) && (action.target === undefined || typeof action.target === 'string')) {
    return { type: 'power', id: action.id, ...(action.target === undefined ? {} : { target: action.target }) };
  }
  if (action.type === 'move') return { type: 'move', ...parseMove(action) };
  throw new HttpError(400, 'Invalid action.');
}

/** Fixed-window limiter for room creation and joining. Per replica, which is sufficient while the beta runs one replica. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}
  allow(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      return true;
    }
    return ++entry.count <= this.limit;
  }
}

function clientKey(req: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').map(part => part.trim()).filter(Boolean).at(-1) : undefined;
  return forwarded || req.socket.remoteAddress || 'unknown';
}

export type AppOptions = {
  staticRoot?: string; trustProxy?: boolean; limiter?: RateLimiter; feedbackLimiter?: RateLimiter; feedbackAuthLimiter?: RateLimiter; feedbackPassword?: string;
  authLimiter?: RateLimiter; isShuttingDown?: () => boolean; accounts?: AccountStore; auth?: AuthConfig;
  /** Local development only: opens /feedback and /statistics without a password to requests from this machine. */
  openAdminToLoopback?: boolean;
  /** Origin players use to reach the server; makes the Open Graph URLs in index.html absolute. */
  publicOrigin?: string;
  /** Direct challenges; requires sign-in. */
  challenges?: ChallengeStore;
  /** Discord application public key; enables the `/challenge` interactions endpoint. */
  discordPublicKey?: KeyObject;
  challengeLimiter?: RateLimiter;
};

export const publicOriginToken = '__PUBLIC_ORIGIN__';

const isLoopback = (address: string | undefined) => address === '::1' || address === '::ffff:127.0.0.1' || /^127\./.test(address ?? '');

export function createHandler(store: GameStore, options: AppOptions = {}) {
  const root = resolve(options.staticRoot ?? 'dist');
  const indexPath = resolve(root, 'index.html');
  const limiter = options.limiter ?? new RateLimiter(Number(process.env.ROOM_RATE_LIMIT || 30), 10 * 60 * 1000);
  const feedbackLimiter = options.feedbackLimiter ?? new RateLimiter(5, 10 * 60 * 1000);
  const authLimiter = options.authLimiter ?? new RateLimiter(Number(process.env.AUTH_RATE_LIMIT || 60), 10 * 60 * 1000);
  const feedbackAuthLimiter = options.feedbackAuthLimiter ?? new RateLimiter(10, 10 * 60 * 1000);
  const feedbackPassword = options.feedbackPassword ?? process.env.FEEDBACK_ADMIN_PASSWORD;
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === 'true';
  const { accounts, auth } = options;
  const secure = auth?.publicUrl.protocol === 'https:';
  // The __Host- prefix pins the session cookie to this exact host over HTTPS; it cannot be used over plain-HTTP development.
  const sessionCookie = secure ? '__Host-pp_session' : 'pp_session';
  const clients = new Map((auth?.providers ?? []).map(provider => [provider.id, new OidcClient(provider, `${auth!.publicUrl.origin}/api/auth/${provider.id}/callback`)]));
  const loginCookies = { login: 'pp_login', game: 'pp_login_game', page: 'pp_login_page', challenge: 'pp_login_challenge' };
  const { challenges, discordPublicKey } = options;
  const challengeLimiter = options.challengeLimiter ?? new RateLimiter(Number(process.env.CHALLENGE_RATE_LIMIT || 20), 10 * 60 * 1000);
  const authCookiePath = '/api/auth';

  const clearSession = () => setCookie(sessionCookie, '', { maxAge: 0, secure });
  const home = (game?: string, signin?: string, page = '/', challenge?: string) => {
    const query = new URLSearchParams({ ...(game ? { game } : {}), ...(challenge && !game ? { challenge } : {}), ...(signin ? { signin } : {}) }).toString();
    return query ? `${page}?${query}` : page;
  };

  /** Mutating account requests must come from this site. SameSite=Lax cookies already block cross-site sends; this is defense in depth. */
  function requireSameOrigin(req: IncomingMessage) {
    if (req.headers.origin && req.headers.origin !== auth!.publicUrl.origin) throw new HttpError(403, 'Cross-origin requests are not allowed.');
  }

  /** The requester's account once it has a username, for linking game seats; undefined when sign-in is disabled. */
  const signedInUser = accounts && auth ? async (req: IncomingMessage): Promise<string | null> => {
    const token = readCookies(req).get(sessionCookie);
    const account = token ? await accounts.find(token) : null;
    return account?.username ? account.id : null;
  } : undefined;

  /** Account endpoints. Returns false when the path is not an account endpoint. */
  async function authRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!accounts || !auth) return false;
    const send = (status: number, body: unknown, cookies?: string[]) => { json(res, status, body, cookies); return true; };
    const go = (location: string, cookies?: string[]) => { redirect(res, location, cookies); return true; };
    const describe = (error: unknown) => error instanceof OidcError ? error.message : error instanceof Error ? error.name : 'unknown error';
    const cookies = readCookies(req);
    const token = cookies.get(sessionCookie);
    const flow = /^\/api\/auth\/([a-z0-9-]{1,32})\/(login|callback)$/.exec(url.pathname);
    if (flow) {
      const client = clients.get(flow[1]);
      if (!client) return false;
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed.' });
      if (flow[2] === 'login') {
        // Sign-in returns to the profile page when started there, otherwise to the lobby or the player's game.
        const page = url.searchParams.get('to') === 'profile' ? '/profile' : '/';
        if (!authLimiter.allow(clientKey(req, trustProxy))) return go(home(undefined, 'throttled', page));
        const requested = url.searchParams.get('game');
        const game = requested && gameIdPattern.test(requested) ? requested : '';
        const requestedChallenge = url.searchParams.get('challenge');
        const challenge = !game && requestedChallenge && challengeIdPattern.test(requestedChallenge) ? requestedChallenge : '';
        try {
          const started = await client.begin();
          return go(started.url, [
            setCookie(loginCookies.login, started.cookie, { maxAge: 600, path: authCookiePath, secure }),
            setCookie(loginCookies.game, game, { maxAge: game ? 600 : 0, path: authCookiePath, secure }),
            setCookie(loginCookies.challenge, challenge, { maxAge: challenge ? 600 : 0, path: authCookiePath, secure }),
            setCookie(loginCookies.page, page === '/profile' ? 'profile' : '', { maxAge: page === '/profile' ? 600 : 0, path: authCookiePath, secure }),
          ]);
        } catch (error) {
          console.error(`Sign-in could not start: ${describe(error)}`);
          return go(home(undefined, 'failed', page));
        }
      }
      const returned = cookies.get(loginCookies.game);
      const game = returned && gameIdPattern.test(returned) ? returned : undefined;
      const page = cookies.get(loginCookies.page) === 'profile' ? '/profile' : '/';
      const returnedChallenge = cookies.get(loginCookies.challenge);
      const challenge = returnedChallenge && challengeIdPattern.test(returnedChallenge) ? returnedChallenge : undefined;
      const spent = [
        setCookie(loginCookies.login, '', { maxAge: 0, path: authCookiePath, secure }),
        setCookie(loginCookies.game, '', { maxAge: 0, path: authCookiePath, secure }),
        setCookie(loginCookies.challenge, '', { maxAge: 0, path: authCookiePath, secure }),
        setCookie(loginCookies.page, '', { maxAge: 0, path: authCookiePath, secure }),
      ];
      if (!authLimiter.allow(clientKey(req, trustProxy))) return go(home(game, 'throttled', page, challenge), spent);
      try {
        const subject = await client.complete(url.searchParams, cookies.get(loginCookies.login));
        const session = await accounts.signIn(client.provider.id, subject);
        if (token) await accounts.signOut(token);
        return go(home(game, undefined, page, challenge), [...spent, setCookie(sessionCookie, session.token, { maxAge: SESSION_TTL_SECONDS, secure })]);
      } catch (error) {
        const denied = error instanceof OidcError && error.denied;
        if (!denied) console.error(`Sign-in failed: ${describe(error)}`);
        return go(home(game, denied ? 'cancelled' : 'failed', page, challenge), spent);
      }
    }
    if (url.pathname === '/api/profile') {
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed.' });
      const account = token ? await accounts.find(token) : null;
      if (!account) return send(401, { error: 'Sign in to see your profile.' }, token ? [clearSession()] : []);
      const before = url.searchParams.get('before');
      const cursor = before === null ? undefined : parseCursor(before);
      const [page, first] = await Promise.all([
        store.finishedGames(account.id, cursor),
        cursor ? null : Promise.all([store.playerRecord(account.id), store.activeGames(account.id)]),
      ]);
      return send(200, {
        username: account.username,
        avatar: account.avatar,
        rating: account.rating,
        ...(first ? { record: first[0], active: first[1].games, moreActive: first[1].more } : {}),
        games: page.games,
        next: page.next && encodeCursor(page.next),
      } satisfies ProfileResponse);
    }
    if (url.pathname === '/api/auth/session') {
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed.' });
      const account = token ? await accounts.find(token) : null;
      const providers = auth.providers.map(({ id, name }) => ({ id, name }));
      return send(200, { providers, user: account ? { username: account.username } : null }, token && !account ? [clearSession()] : []);
    }
    if (url.pathname === '/api/auth/username' || url.pathname === '/api/auth/avatar') {
      if (req.method !== 'POST') return send(405, { error: 'Method not allowed.' });
      requireSameOrigin(req);
      if (!token) throw new HttpError(401, 'Sign in to continue.');
      if (!authLimiter.allow(clientKey(req, trustProxy))) return send(429, { error: 'Too many attempts. Try again later.' });
      const body = await readBody(req) as { username?: unknown; avatar?: unknown } | null;
      if (url.pathname === '/api/auth/avatar') {
        const avatar = body?.avatar;
        if (!isPieceType(avatar)) throw new HttpError(400, 'Choose a game piece as your avatar.');
        await accounts.setAvatar(token, avatar);
        return send(200, { avatar });
      }
      const username = body?.username;
      if (!isValidUsername(username)) throw new HttpError(400, USERNAME_RULES);
      if (!isUsernameAllowed(username)) throw new HttpError(422, 'That username isn’t available. Try a different one.');
      const account = await accounts.setUsername(token, username);
      return send(200, { user: { username: account.username } });
    }
    if (url.pathname === '/api/auth/logout') {
      if (req.method !== 'POST') return send(405, { error: 'Method not allowed.' });
      requireSameOrigin(req);
      if (token) await accounts.signOut(token);
      return send(200, { ok: true }, [clearSession()]);
    }
    if (url.pathname === '/api/auth/account') {
      if (req.method !== 'DELETE') return send(405, { error: 'Method not allowed.' });
      requireSameOrigin(req);
      if (!token || !(await accounts.deleteAccount(token))) throw new HttpError(401, 'Sign in to continue.');
      return send(200, { ok: true }, [clearSession()]);
    }
    return false;
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/healthz') return json(res, 200, { status: 'ok' });
    if ((url.pathname.startsWith('/api/auth/') || url.pathname === '/api/profile') && (await authRoute(req, res, url))) return;
    if (url.pathname === '/readyz') {
      if (options.isShuttingDown?.()) return json(res, 503, { status: 'shutting down' });
      try {
        return (await store.ready()) ? json(res, 200, { status: 'ready' }) : json(res, 503, { status: 'database schema is not migrated' });
      } catch {
        return json(res, 503, { status: 'database unavailable' });
      }
    }
    const isStatistics = url.pathname === '/statistics';
    if (isStatistics || url.pathname === '/feedback' || url.pathname.startsWith('/feedback/')) {
      const localAdmin = options.openAdminToLoopback === true && isLoopback(req.socket.remoteAddress);
      if (!feedbackPassword && !localAdmin) return json(res, 503, { error: isStatistics ? 'Statistics access is not configured.' : 'Feedback review is not configured.' });
      const auth = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(req.headers.authorization || '');
      const credentials = auth ? Buffer.from(auth[1], 'base64').toString('utf8') : '';
      const supplied = Buffer.from(credentials);
      const expected = Buffer.from(`feedback:${feedbackPassword}`);
      if (!localAdmin && (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))) {
        if (req.headers.authorization && !feedbackAuthLimiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many attempts. Try again later.' });
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Feedback", charset="UTF-8"', 'Cache-Control': 'no-store', ...securityHeaders });
        return res.end('Authentication required.');
      }
      if (isStatistics && req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return json(res, 405, { error: 'Method not allowed.' });
      }
      if ((isStatistics || url.pathname === '/feedback') && (req.method === 'GET' || req.method === 'HEAD')) {
        const period = statisticsPeriods.find(p => p.id === url.searchParams.get('period')) ?? statisticsPeriods[0];
        const page = isStatistics
          ? statisticsPage(await store.powerStatistics(period), period, url.searchParams.get('order'))
          : feedbackPage(await store.listFeedback());
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          ...(isStatistics ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
          ...securityHeaders,
        });
        return res.end(req.method === 'HEAD' ? undefined : page);
      }
      const discard = /^\/feedback\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/discard$/i.exec(url.pathname);
      if (discard && req.method === 'POST') {
        let origin: URL;
        try { origin = new URL(req.headers.origin || ''); } catch { return json(res, 403, { error: 'Invalid request origin.' }); }
        if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) return json(res, 403, { error: 'Invalid request origin.' });
        if (!await store.discardFeedback(discard[1])) return json(res, 404, { error: 'Feedback not found.' });
        res.writeHead(303, { Location: '/feedback', 'Cache-Control': 'no-store', ...securityHeaders });
        return res.end();
      }
      return json(res, 404, { error: 'Not found.' });
    }
    if (url.pathname === '/api/feedback' && req.method === 'POST') {
      if (!feedbackLimiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many feedback submissions. Try again later.' });
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || !('message' in body) || typeof body.message !== 'string') {
        throw new HttpError(400, 'Enter feedback between 1 and 2000 characters.');
      }
      const message = body.message.trim();
      if (!message || message.length > 2000 || message.includes('\0')) {
        throw new HttpError(400, 'Enter feedback between 1 and 2000 characters.');
      }
      await store.submitFeedback(message);
      return json(res, 201, { ok: true });
    }
    if (url.pathname === '/api/discord/interactions') {
      if (!discordPublicKey || !challenges || !auth) return json(res, 404, { error: 'Not found.' });
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
      const raw = await readText(req);
      const header = (name: string) => { const value = req.headers[name]; return typeof value === 'string' ? value : undefined; };
      if (!verifyDiscordRequest(discordPublicKey, header('x-signature-ed25519'), header('x-signature-timestamp'), raw)) {
        return json(res, 401, { error: 'Invalid request signature.' });
      }
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'Invalid JSON.' }); }
      return json(res, 200, await handleInteraction(body, {
        allow: host => challengeLimiter.allow(`discord:${host}`),
        create: async ({ host, opponent }) => (await challenges.create(host, opponent)).id,
        link: id => `${auth.publicUrl.origin}/?challenge=${id}`,
      }));
    }
    const challengeRoute = /^\/api\/challenges\/([A-Za-z0-9_-]{1,64})(\/accept)?$/.exec(url.pathname);
    if (challengeRoute) {
      if (!challenges || !signedInUser || !auth) return json(res, 404, { error: 'Not found.' });
      const [, id, accept] = challengeRoute;
      if (!challengeIdPattern.test(id)) return json(res, 404, { error: 'This challenge doesn’t exist or was removed.' });
      const allowed = accept ? req.method === 'POST' : req.method === 'GET' || req.method === 'DELETE';
      if (!allowed) return json(res, 405, { error: 'Method not allowed.' });
      if (req.method !== 'GET') {
        requireSameOrigin(req);
        if (!authLimiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many attempts. Try again later.' });
      }
      const userId = await signedInUser(req);
      if (!userId) return json(res, 401, { error: 'Sign in with Discord to answer this challenge.' });
      if (req.method === 'GET') return json(res, 200, await challenges.describe(id, userId));
      if (accept) return json(res, 200, await challenges.accept(id, userId));
      await challenges.cancel(id, userId);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      if (!limiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many new games. Try again later.' });
      return json(res, 201, await store.create(await signedInUser?.(req) ?? null));
    }
    const match = /^\/api\/rooms\/([A-Za-z0-9_-]{1,64})(?:\/(join|action))?$/.exec(url.pathname);
    if (match) {
      const [, id, operation] = match;
      if (!operation && req.method === 'DELETE' && signedInUser) {
        requireSameOrigin(req);
        if (!authLimiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many attempts. Try again later.' });
        const userId = await signedInUser(req);
        if (!userId) return json(res, 401, { error: 'Sign in to discard your game.' });
        await store.discard(id, userId);
        return json(res, 200, { ok: true });
      }
      if (operation === 'join' && req.method === 'POST') {
        if (!limiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many attempts. Try again later.' });
        return json(res, 200, await store.join(id, await signedInUser?.(req) ?? null));
      }
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      if (!token) return json(res, 401, { error: 'Your player session is not valid.' });
      if (!operation && req.method === 'GET') return json(res, 200, await store.view(id, token, signedInUser && (() => signedInUser(req))));
      if (operation === 'action' && req.method === 'POST') {
        const action = parseAction(await readBody(req));
        return json(res, 200, await store.act(id, token, action, await signedInUser?.(req)));
      }
      return json(res, 405, { error: 'Method not allowed.' });
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
    let path: string;
    try {
      // The client renders the lobby, games and the profile page from index.html.
      path = resolve(root, `.${decodeURIComponent(url.pathname === '/' || url.pathname === '/profile' ? '/index.html' : url.pathname)}`);
    } catch {
      return json(res, 400, { error: 'Bad request.' });
    }
    if (!path.startsWith(root + sep)) return json(res, 404, { error: 'Not found.' });
    try {
      let contents: Buffer | string = await readFile(path);
      if (path === indexPath) contents = contents.toString('utf8').replaceAll(publicOriginToken, options.publicOrigin ?? '');
      const cache = path.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, {
        'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': cache, ...securityHeaders,
        ...(extname(path) === '.html' ? appPageHeaders : {}),
      });
      res.end(req.method === 'HEAD' ? undefined : contents);
    } catch {
      json(res, 404, { error: 'Not found.' });
    }
  }

  return async function handler(req: IncomingMessage, res: ServerResponse) {
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    try {
      await route(req, res);
    } catch (error) {
      if (res.headersSent) return void res.end();
      if (error instanceof HttpError) return json(res, error.status, { error: error.message });
      // Log only the error class and code: request URLs and headers carry room IDs and seat tokens.
      const code = (error as { code?: string }).code;
      console.error(`Request failed: ${error instanceof Error ? error.name : 'Error'}${code ? ` (${code})` : ''}`);
      json(res, 503, { error: 'The game server is temporarily unavailable. Try again shortly.' });
    }
  };
}
