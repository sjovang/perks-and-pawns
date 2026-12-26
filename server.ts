import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { Match, type MatchAction } from './src/online-match';
import type { Side } from './src/game';

type Room = { match: Match; tokens: Partial<Record<Side, string>>; seen: Partial<Record<Side, number>>; updated: number };
const rooms = new Map<string, Room>();
const token = () => randomBytes(24).toString('base64url');
const port = Number(process.env.PORT || 3000);
const root = resolve('dist');

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage): Promise<unknown> {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 16384) throw new Error('Request too large.');
  }
  return JSON.parse(data || '{}');
}

export async function handler(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/api/rooms' && req.method === 'POST') {
    const id = token(), secret = token();
    rooms.set(id, { match: new Match(), tokens: { white: secret }, seen: { white: Date.now() }, updated: Date.now() });
    return json(res, 201, { id, token: secret, side: 'white' });
  }
  const match = /^\/api\/rooms\/([A-Za-z0-9_-]+)(?:\/(join|action))?$/.exec(url.pathname);
  if (match) {
    const room = rooms.get(match[1]);
    if (!room) return json(res, 404, { error: 'Game not found or expired.' });
    if (match[2] === 'join' && req.method === 'POST') {
      if (room.tokens.black) return json(res, 409, { error: 'This game already has two players.' });
      const secret = token();
      room.tokens.black = secret;
      room.seen.black = room.updated = Date.now();
      return json(res, 200, { token: secret, side: 'black' });
    }
    const secret = req.headers.authorization?.replace(/^Bearer /, '');
    const side: Side | undefined = secret ? (room.tokens.white === secret ? 'white' : room.tokens.black === secret ? 'black' : undefined) : undefined;
    if (!side) return json(res, 401, { error: 'Your player session is not valid.' });
    room.seen[side] = room.updated = Date.now();
    if (!match[2] && req.method === 'GET') {
      const opponent = side === 'white' ? 'black' : 'white';
      return json(res, 200, { ...room.match.view(side), joined: !!room.tokens[opponent], online: !!room.seen[opponent] && Date.now() - room.seen[opponent]! < 15000 });
    }
    if (match[2] === 'action' && req.method === 'POST') {
      if (!room.tokens.black) return json(res, 409, { error: 'Wait for your opponent to join.' });
      try {
        room.match.act(side, await body(req) as MatchAction);
        return json(res, 200, { ok: true });
      } catch (error) {
        return json(res, 400, { error: error instanceof Error ? error.message : 'Invalid action.' });
      }
    }
    return json(res, 405, { error: 'Method not allowed.' });
  }
  if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
  const path = resolve(root, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
  if (!path.startsWith(root + sep)) return json(res, 404, { error: 'Not found.' });
  try {
    const contents = await readFile(path);
    const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
    res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : contents);
  } catch {
    json(res, 404, { error: 'Not found.' });
  }
}

const vite = process.argv.includes('--dev') ? await (await import('vite')).createServer({ server: { middlewareMode: true }, appType: 'spa' }) : null;
const server = createServer((req, res) => {
  const handle = () => { void handler(req, res).catch(() => json(res, 500, { error: 'Server error.' })); };
  if (vite && !req.url?.startsWith('/api/')) vite.middlewares(req, res, handle);
  else handle();
});
server.listen(port, () => console.log(`Night Gambit listening on http://localhost:${port}`));
setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const [id, room] of rooms) if (room.updated < cutoff) rooms.delete(id);
}, 60 * 60 * 1000).unref();
