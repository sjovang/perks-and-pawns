import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { GameStore, HttpError } from './store';
import type { MatchAction } from '../src/online-match';
import { isPromotion, type MoveInput, type Square } from '../src/game';
import { isPowerId } from '../src/powerups';

const securityHeaders = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...securityHeaders });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 16384) throw new HttpError(413, 'Request too large.');
  }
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

function parseAction(value: unknown): MatchAction {
  const action = value as Record<string, unknown> | null;
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') throw new HttpError(400, 'Invalid action.');
  if (action.type === 'concede' || action.type === 'offer-draw') return { type: action.type };
  if (action.type === 'respond-draw' && typeof action.accept === 'boolean') return { type: 'respond-draw', accept: action.accept };
  if (action.type === 'setup' && typeof action.interval === 'number' && (action.fogOfWar === undefined || typeof action.fogOfWar === 'boolean') &&
      (action.variant === undefined || action.variant === 'standard' || action.variant === 'chess960')) {
    return { type: 'setup', interval: action.interval, fogOfWar: action.fogOfWar, ...(action.variant === undefined ? {} : { variant: action.variant }) };
  }
  if (action.type === 'ban' && isPowerId(action.id)) return { type: 'ban', id: action.id };
  if (action.type === 'power' && isPowerId(action.id) && (action.target === undefined || typeof action.target === 'string')) {
    return { type: 'power', id: action.id, ...(action.target === undefined ? {} : { target: action.target }) };
  }
  if (action.type === 'move') return { type: 'move', ...parseMove(action) };
  if (action.type === 'claim-draw') return { type: 'claim-draw', ...(action.move === undefined ? {} : { move: parseMove(action.move) }) };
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

export type AppOptions = { staticRoot?: string; trustProxy?: boolean; limiter?: RateLimiter; feedbackLimiter?: RateLimiter; isShuttingDown?: () => boolean };

export function createHandler(store: GameStore, options: AppOptions = {}) {
  const root = resolve(options.staticRoot ?? 'dist');
  const limiter = options.limiter ?? new RateLimiter(Number(process.env.ROOM_RATE_LIMIT || 30), 10 * 60 * 1000);
  const feedbackLimiter = options.feedbackLimiter ?? new RateLimiter(5, 10 * 60 * 1000);
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY === 'true';

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/healthz') return json(res, 200, { status: 'ok' });
    if (url.pathname === '/readyz') {
      if (options.isShuttingDown?.()) return json(res, 503, { status: 'shutting down' });
      try {
        return (await store.ready()) ? json(res, 200, { status: 'ready' }) : json(res, 503, { status: 'database schema is not migrated' });
      } catch {
        return json(res, 503, { status: 'database unavailable' });
      }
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
    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      if (!limiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many new games. Try again later.' });
      return json(res, 201, await store.create());
    }
    const match = /^\/api\/rooms\/([A-Za-z0-9_-]{1,64})(?:\/(join|action))?$/.exec(url.pathname);
    if (match) {
      const [, id, operation] = match;
      if (operation === 'join' && req.method === 'POST') {
        if (!limiter.allow(clientKey(req, trustProxy))) return json(res, 429, { error: 'Too many attempts. Try again later.' });
        return json(res, 200, await store.join(id));
      }
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      if (!token) return json(res, 401, { error: 'Your player session is not valid.' });
      if (!operation && req.method === 'GET') return json(res, 200, await store.view(id, token));
      if (operation === 'action' && req.method === 'POST') {
        return json(res, 200, await store.act(id, token, parseAction(await readBody(req))));
      }
      return json(res, 405, { error: 'Method not allowed.' });
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
    let path: string;
    try {
      path = resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
    } catch {
      return json(res, 400, { error: 'Bad request.' });
    }
    if (!path.startsWith(root + sep)) return json(res, 404, { error: 'Not found.' });
    try {
      const contents = await readFile(path);
      const cache = path.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': cache, ...securityHeaders });
      res.end(req.method === 'HEAD' ? undefined : contents);
    } catch {
      json(res, 404, { error: 'Not found.' });
    }
  }

  return async function handler(req: IncomingMessage, res: ServerResponse) {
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
