import { createPool, ensureAppRole, migrate } from './db';
import { AccountStore } from './accounts';
import { GameStore } from './store';

const command = process.argv[2];
const pool = createPool({ max: 2, applicationName: `perks-and-pawns-${command}` });

try {
  if (command === 'migrate') {
    const applied = await migrate(pool, console.log);
    console.log(applied.length ? `Schema is up to date (${applied.length} applied).` : 'Schema is already up to date.');
    const user = process.env.APP_DB_USER, password = process.env.APP_DB_PASSWORD;
    if (user && password) {
      await ensureAppRole(pool, user, password);
      console.log(`Runtime role ${user} is configured.`);
    }
  } else if (command === 'cleanup') {
    const removed = await new GameStore(pool).cleanup();
    console.log(`Removed ${removed.games} expired unfinished games and ${removed.seats} expired seat credentials.`);
    const accounts = await new AccountStore(pool).cleanup();
    console.log(`Removed ${accounts.sessions} expired sign-in sessions and ${accounts.accounts} accounts that never chose a username.`);
  } else {
    console.error('Usage: cli <migrate|cleanup>');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`${command} failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
