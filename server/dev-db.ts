import { execFile } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Pool } from 'pg';

const container = promisify(execFile);
const name = 'pawns-and-perks-dev-pg';
const label = 'pawns-and-perks.local-dev=postgres';

export function usesLocalDevDatabase(env = process.env): boolean {
  return !['DATABASE_URL', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE'].some(key => env[key]);
}

export const localDevDatabase = {
  connectionString: 'postgres://postgres:devpass@127.0.0.1:55432/game',
  ssl: false as const,
};

export async function startLocalDevDatabase(): Promise<void> {
  try {
    const args = ['ls', '--quiet', '--label', label];
    const includesDatabase = (ids: string) => ids.split(/\r?\n/).includes(name);
    if (includesDatabase((await container('container', args)).stdout)) return;
    console.log('Starting the local PostgreSQL container...');
    if (includesDatabase((await container('container', [...args, '--all'])).stdout)) {
      await container('container', ['start', name]);
    } else {
      await container('container', [
        'run', '--detach', '--name', name, '--label', label, '--publish', '127.0.0.1:55432:5432',
        '--env', 'POSTGRES_PASSWORD=devpass', '--env', 'POSTGRES_DB=game', 'docker.io/library/postgres:16-alpine',
      ]);
    }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    const detail = failure.code === 'ENOENT' ? 'Apple’s container CLI is not installed.' : failure.stderr?.trim() || failure.message;
    throw new Error(`${detail}\nStart Apple’s container service with \`container system start\`, or set DATABASE_URL for your own PostgreSQL server.`);
  }
}

export async function waitForLocalDevDatabase(pool: Pool): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (true) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'ECONNREFUSED' && code !== '57P03' && code !== 'ECONNRESET') throw error;
      if (Date.now() >= deadline) throw new Error(`PostgreSQL did not become ready. Check \`container logs ${name}\`.`);
      await setTimeout(500);
    }
  }
}
