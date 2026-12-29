import { createServer, type RequestListener } from 'node:http';
import { createPool, migrate } from './server/db';
import { createHandler, publicOriginToken } from './server/app';
import { AccountStore } from './server/accounts';
import { loadAuthConfig } from './server/oidc';
import { GameStore } from './server/store';
import { ChallengeStore } from './server/challenges';
import { discordPublicKey } from './server/discord';
import { localDevDatabase, startLocalDevDatabase, usesLocalDevDatabase, waitForLocalDevDatabase } from './server/dev-db';

const requestedPort = Number(process.env.PORT || 3000);
const dev = process.argv.includes('--dev');
let onRequest: RequestListener = (_req, res) => {
  res.writeHead(503).end('Server is starting.');
};
const server = createServer((req, res) => onRequest(req, res));
server.keepAliveTimeout = 65000;

function listen(port: number) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.listen(port);
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

try {
  try {
    await listen(requestedPort);
  } catch (error) {
    if (!dev || process.env.PORT || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    console.log(`Port ${requestedPort} is in use; selecting a free port.`);
    await listen(0);
  }
} catch (error) {
  console.error(`Could not start the HTTP server: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Expected a TCP listening address.');
const { port } = address;

let auth: ReturnType<typeof loadAuthConfig>;
try {
  auth = loadAuthConfig(process.env, { port, dev });
} catch (error) {
  console.error(`Invalid sign-in configuration: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const discordSignIn = auth.providers.some(provider => provider.id === 'discord');
let discordKey: ReturnType<typeof discordPublicKey> | undefined;
try {
  const hex = process.env.DISCORD_PUBLIC_KEY?.trim();
  if (hex && !discordSignIn) throw new Error('DISCORD_PUBLIC_KEY requires Discord sign-in (DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET).');
  discordKey = hex ? discordPublicKey(hex) : undefined;
} catch (error) {
  console.error(`Invalid Discord configuration: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (discordKey) console.log(`Discord /challenge is enabled. Set the interactions endpoint URL to ${auth.publicUrl.origin}/api/discord/interactions`);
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

const publicOrigin = (process.env.PUBLIC_URL?.trim() || dev) ? auth.publicUrl.origin : undefined;
// Without FEEDBACK_ADMIN_PASSWORD, local development opens /feedback and /statistics to this machine only.
const openAdminToLoopback = dev && !process.env.FEEDBACK_ADMIN_PASSWORD;
if (openAdminToLoopback) console.log('Feedback and statistics views are open without a password to requests from this machine. Set FEEDBACK_ADMIN_PASSWORD to require sign-in.');
const handler = createHandler(store, {
  accounts: new AccountStore(pool), auth, publicOrigin, openAdminToLoopback, isShuttingDown: () => shuttingDown,
  ...(discordSignIn ? { challenges: new ChallengeStore(pool, store) } : {}), discordPublicKey: discordKey,
});
const vite = dev ? await (await import('vite')).createServer({
  server: { middlewareMode: true, hmr: { server } },
  appType: 'spa',
  plugins: [{ name: 'public-origin', transformIndexHtml: html => html.replaceAll(publicOriginToken, publicOrigin ?? '') }],
}) : null;
onRequest = (req, res) => {
  if (vite && !req.url?.startsWith('/api/') && !/^\/(?:feedback(?:\/|\?|$)|statistics(?:\?|$))/.test(req.url || '') && !['/healthz', '/readyz'].includes(req.url || '')) vite.middlewares(req, res, () => void handler(req, res));
  else void handler(req, res);
};
console.log(`Perks & Pawns listening on http://localhost:${port}`);

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received; draining connections.`);
  const force = setTimeout(() => process.exit(1), 15000);
  force.unref();
  const closed = new Promise<void>(resolve => server.close(() => resolve()));
  server.closeIdleConnections();
  await Promise.all([closed, vite?.close()]);
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
