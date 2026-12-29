import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createHandler, publicOriginToken } from '../server/app';
import { GameStore } from '../server/store';

describe('index.html link previews', () => {
  it('makes Open Graph URLs absolute only when the public origin is known', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pp-static-'));
    await writeFile(join(root, 'index.html'), `<meta property="og:image" content="${publicOriginToken}/og-image.png">`);
    const pool = new pg.Pool();
    const store = new GameStore(pool);
    const page = async (publicOrigin?: string) => {
      const handler = createHandler(store, { staticRoot: root, publicOrigin });
      const server = createServer((req, res) => void handler(req, res));
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        return await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/?game=abc`)).text();
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    };
    try {
      expect(await page('https://pawns.example')).toBe('<meta property="og:image" content="https://pawns.example/og-image.png">');
      expect(await page()).toBe('<meta property="og:image" content="/og-image.png">');
    } finally {
      await pool.end();
      await rm(root, { recursive: true });
    }
  });
});

describe('static security headers', () => {
  it('forbids framing the app and sends HSTS only for an HTTPS public URL', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pp-static-'));
    await writeFile(join(root, 'index.html'), '<p>app</p>');
    const pool = new pg.Pool();
    const store = new GameStore(pool);
    const headers = async (publicUrl: string) => {
      const handler = createHandler(store, { staticRoot: root, auth: { publicUrl: new URL(publicUrl), providers: [] } });
      const server = createServer((req, res) => void handler(req, res));
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        return (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)).headers;
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    };
    try {
      const secure = await headers('https://pawns.example');
      expect(secure.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(secure.get('x-frame-options')).toBe('DENY');
      expect(secure.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
      expect((await headers('http://localhost:3000')).get('strict-transport-security')).toBeNull();
    } finally {
      await pool.end();
      await rm(root, { recursive: true });
    }
  });
});
