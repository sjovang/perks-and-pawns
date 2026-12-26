import { createServer } from 'node:http';
import { createPool, migrate } from './server/db';
import { createHandler } from './server/app';
import { GameStore } from './server/store';

const port = Number(process.env.PORT || 3000);
const dev = process.argv.includes('--dev');
const pool = createPool();
const store = new GameStore(pool);
let shuttingDown = false;

// Local development applies migrations on start; deployed environments run them in a separate migration job.
if (dev || process.env.MIGRATE_ON_START === 'true') await migrate(pool, console.log);

const handler = createHandler(store, { isShuttingDown: () => shuttingDown });
const vite = dev ? await (await import('vite')).createServer({ server: { middlewareMode: true }, appType: 'spa' }) : null;
const server = createServer((req, res) => {
  if (vite && !req.url?.startsWith('/api/') && !['/healthz', '/readyz'].includes(req.url || '')) vite.middlewares(req, res, () => void handler(req, res));
  else void handler(req, res);
});
server.keepAliveTimeout = 65000;
server.listen(port, () => console.log(`Pawns&Perks listening on http://localhost:${port}`));

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received; draining connections.`);
  const force = setTimeout(() => process.exit(1), 15000);
  force.unref();
  server.close();
  server.closeIdleConnections();
  await new Promise<void>(resolve => server.on('close', resolve));
  await vite?.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
