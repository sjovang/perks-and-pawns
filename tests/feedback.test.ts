import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createHandler, RateLimiter } from '../server/app';
import { GameStore } from '../server/store';

describe('feedback review', () => {
  it('protects review and discard, escapes messages, and rejects cross-origin deletion', async () => {
    const pool = new pg.Pool();
    const store = new GameStore(pool);
    const id = '00000000-0000-4000-8000-000000000001';
    const list = vi.spyOn(store, 'listFeedback').mockResolvedValue([{ id, message: '<script>bad</script>', created_at: new Date('2020-01-01T12:00:00Z') }]);
    const discard = vi.spyOn(store, 'discardFeedback').mockResolvedValue(true);
    const handler = createHandler(store, { feedbackPassword: 'correct horse', feedbackAuthLimiter: new RateLimiter(2, 60_000) });
    const server = createServer((req, res) => void handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const auth = `Basic ${Buffer.from('feedback:correct horse').toString('base64')}`;
    try {
      const noAuth = await fetch(`${base}/feedback`);
      expect(noAuth.status).toBe(401);
      expect(noAuth.headers.get('www-authenticate')).toContain('Basic');
      expect((await fetch(`${base}/feedback/${id}/discard`, { method: 'POST' })).status).toBe(401);
      const page = await fetch(`${base}/feedback`, { headers: { authorization: auth } });
      expect(page.status).toBe(200);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(await page.text()).toContain('&lt;script&gt;bad&lt;/script&gt;');
      expect(list).toHaveBeenCalledOnce();
      expect((await fetch(`${base}/feedback/${id}/discard`, { method: 'POST', headers: { authorization: auth, origin: 'https://evil.example' } })).status).toBe(403);
      expect((await fetch(`${base}/feedback/${id}/discard`, { method: 'POST', headers: { authorization: auth } })).status).toBe(403);
      expect(discard).not.toHaveBeenCalled();
      expect((await fetch(`${base}/feedback/${id}/discard`, { method: 'POST', headers: { authorization: auth, origin: base }, redirect: 'manual' })).status).toBe(303);
      expect(discard).toHaveBeenCalledWith(id);
      const wrong = { authorization: `Basic ${Buffer.from('feedback:wrong').toString('base64')}` };
      expect((await fetch(`${base}/feedback`, { headers: wrong })).status).toBe(401);
      expect((await fetch(`${base}/feedback`, { headers: wrong })).status).toBe(401);
      expect((await fetch(`${base}/feedback`, { headers: wrong })).status).toBe(429);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await pool.end();
    }
  });

  it('fails closed when the password is not configured', async () => {
    const pool = new pg.Pool();
    const handler = createHandler(new GameStore(pool), { feedbackPassword: '' });
    const server = createServer((req, res) => void handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect((await fetch(`${base}/feedback`)).status).toBe(503);
      expect((await fetch(`${base}/statistics`)).status).toBe(503);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await pool.end();
    }
  });

  it('opens admin views without a password only to loopback requests in local development', async () => {
    const pool = new pg.Pool();
    const store = new GameStore(pool);
    vi.spyOn(store, 'listFeedback').mockResolvedValue([]);
    const handler = createHandler(store, { feedbackPassword: '', openAdminToLoopback: true });
    const server = createServer((req, res) => void handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect((await fetch(`${base}/feedback`)).status).toBe(200);
      const remote = { socket: { remoteAddress: '192.168.1.20' }, headers: {}, url: '/feedback', method: 'GET' };
      let status = 0;
      await handler(remote as never, { headersSent: false, writeHead: (code: number) => { status = code; }, setHeader() {}, end() {} } as never);
      expect(status).toBe(503);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await pool.end();
    }
  });
});
