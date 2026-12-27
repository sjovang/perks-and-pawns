import { createServer } from 'node:http';
import { createPool, migrate } from './server/db';
import { createHandler } from './server/app';
import { AccountStore } from './server/accounts';
import { loadAuthConfig } from './server/oidc';
import { GameStore } from './server/store';
import { localDevDatabase, startLocalDevDatabase, usesLocalDevDatabase, waitForLocalDevDatabase } from './server/dev-db';

const port = Number(process.env.PORT || 3000);
const dev = process.argv.includes('--dev');
let auth: ReturnType<typeof loadAuthConfig>;
try {
  auth = loadAuthConfig(process.env, { port, dev });
} catch (error) {
  console.error(`Invalid sign-in configuration: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
for (const provider of auth.providers) {
  console.log(`${provider.name} sign-in is enabled. Register this redirect URI with the provider: ${auth.publicUrl.origin}/api/auth/${provider.id}/callback`);
}
if (dev && !auth.providers.length) console.log('Sign-in is disabled. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET to enable Discord sign-in.');
const managedDatabase = dev && usesLocalDevDatabase();
if (managedDatabase) {
  try {
    await startLocalDevDatabase();
  } catch (error) {
    console.error(`Could not start local PostgreSQL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
const pool = createPool(managedDatabase ? localDevDatabase : undefined);
const store = new GameStore(pool);
let shuttingDown = false;

// Local development applies migrations on start; deployed environments run them in a separate migration job.
if (dev || process.env.MIGRATE_ON_START === 'true') {
  try {
    if (managedDatabase) await waitForLocalDevDatabase(pool);
    await migrate(pool, console.log);
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    console.error(`Database initialization failed: ${message || code || 'unknown error'}. Check that PostgreSQL is running and the connection settings are correct.`);
    await pool.end();
    process.exit(1);
  }
}

const handler = createHandler(store, { accounts: new AccountStore(pool), auth, isShuttingDown: () => shuttingDown });
const vite = dev ? await (await import('vite')).createServer({ server: { middlewareMode: true }, appType: 'spa' }) : null;
const server = createServer((req, res) => {
  if (vite && !req.url?.startsWith('/api/') && !/^\/feedback(?:\/|\?|$)/.test(req.url || '') && !['/healthz', '/readyz'].includes(req.url || '')) vite.middlewares(req, res, () => void handler(req, res));
  else void handler(req, res);
});
server.keepAliveTimeout = 65000;
server.listen(port, () => console.log(`Perks & Pawns listening on http://localhost:${port}`));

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
