import { createPool, ensureAppRole, migrate } from './db';
import { AccountStore } from './accounts';
import { GameStore } from './store';
import { ChallengeStore } from './challenges';
import { registerCommands } from './discord';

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
    const games = new GameStore(pool);
    const challenges = await new ChallengeStore(pool, games).cleanup();
    console.log(`Removed ${challenges} expired Discord challenges.`);
    const removed = await games.cleanup();
    console.log(`Removed ${removed.games} expired unfinished games and ${removed.seats} expired seat credentials.`);
    const accounts = await new AccountStore(pool).cleanup();
    console.log(`Removed ${accounts.sessions} expired sign-in sessions and ${accounts.accounts} accounts that never chose a username.`);
  } else if (command === 'discord-register') {
    const clientId = process.env.DISCORD_CLIENT_ID, clientSecret = process.env.DISCORD_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw new Error('Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET.');
    await registerCommands(clientId, clientSecret);
    console.log('Registered the /challenge command. Discord can take a few minutes to show it.');
  } else {
    console.error('Usage: cli <migrate|cleanup|discord-register>');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`${command} failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
