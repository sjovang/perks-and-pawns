import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/** Interaction and command constants from the Discord API (v10). */
const PING = 1, APPLICATION_COMMAND = 2;
const PONG = 1, CHANNEL_MESSAGE = 4;
const EPHEMERAL = 1 << 6;
const USER_OPTION = 6;
const USER_INSTALL = 1;
const BOT_DM = 1, PRIVATE_CHANNEL = 2;
/** Discord rejects interactions whose timestamp is far from the current time; stale signed bodies are refused here too. */
const MAX_SKEW_SECONDS = 5 * 60;

/**
 * The `/challenge` command. It is installed to a user's account, not a server, and runs in their DMs and group DMs,
 * where Discord's own user picker selects the opponent. The app never reads the friend list.
 */
export const challengeCommand = {
  name: 'challenge',
  type: 1,
  description: 'Challenge someone to a game of Perks & Pawns',
  integration_types: [USER_INSTALL],
  contexts: [BOT_DM, PRIVATE_CHANNEL],
  options: [{ type: USER_OPTION, name: 'opponent', description: 'Who you want to play', required: true }],
};

/** Parses the application's hex public key from the Discord developer portal. */
export function discordPublicKey(hex: string): KeyObject {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('DISCORD_PUBLIC_KEY must be the 64-character hex public key from the Discord developer portal.');
  // An Ed25519 SubjectPublicKeyInfo is a fixed 12-byte DER prefix followed by the raw 32-byte key.
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });
}

/** Checks Discord's Ed25519 signature over the timestamp and the raw request body. */
export function verifyDiscordRequest(key: KeyObject, signature: string | undefined, timestamp: string | undefined, body: string, now = Date.now()): boolean {
  if (!signature || !timestamp || !/^[0-9a-f]{128}$/i.test(signature) || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signature, 'hex'));
}

type DiscordUser = { id: string; bot?: boolean };
type Interaction = {
  type: number;
  user?: DiscordUser; member?: { user?: DiscordUser };
  data?: { name?: string; options?: { name: string; type: number; value: unknown }[]; resolved?: { users?: Record<string, DiscordUser> } };
};

export type ChallengeRequest = { host: string; opponent: string };
export type InteractionHooks = {
  /** Whether this Discord user may send another challenge now. */
  allow(host: string): boolean;
  /** Records the challenge and returns its ID. */
  create(request: ChallengeRequest): Promise<string>;
  /** The public link for a challenge ID. */
  link(id: string): string;
};

const reply = (content: string) => ({ type: CHANNEL_MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });
const snowflake = /^\d{1,20}$/;

/** Answers a verified interaction. Errors are shown only to the person who ran the command. */
export async function handleInteraction(body: unknown, hooks: InteractionHooks): Promise<unknown> {
  const interaction = body as Interaction | null;
  if (interaction?.type === PING) return { type: PONG };
  if (interaction?.type !== APPLICATION_COMMAND || interaction.data?.name !== challengeCommand.name) return reply('This command isn’t supported.');
  const host = (interaction.user ?? interaction.member?.user)?.id;
  const option = interaction.data.options?.find(item => item.name === 'opponent' && item.type === USER_OPTION);
  const opponent = typeof option?.value === 'string' ? option.value : undefined;
  if (!host || !snowflake.test(host) || !opponent || !snowflake.test(opponent)) return reply('Choose who you want to challenge.');
  if (opponent === host) return reply('You can’t challenge yourself. Pick a friend instead.');
  if (interaction.data.resolved?.users?.[opponent]?.bot) return reply('Bots can’t play Perks & Pawns. Pick a friend instead.');
  if (!hooks.allow(host)) return reply('You’ve sent a lot of challenges. Wait a few minutes, then try again.');
  const id = await hooks.create({ host, opponent });
  return {
    type: CHANNEL_MESSAGE,
    data: {
      content: `<@${host}> challenges <@${opponent}> to a game of Perks & Pawns. Only <@${opponent}> can take the other seat, by signing in with Discord. The challenge expires in 24 hours.`,
      allowed_mentions: { users: [opponent] },
      components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Open challenge', url: hooks.link(id) }] }],
    },
  };
}

/** Registers `/challenge` as the application's only global command, using a client-credentials token. */
export async function registerCommands(clientId: string, clientSecret: string, fetcher: typeof fetch = fetch): Promise<void> {
  const tokenResponse = await fetcher('https://discord.com/api/v10/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'applications.commands.update' }),
  });
  if (!tokenResponse.ok) throw new Error(`Discord refused the client credentials (HTTP ${tokenResponse.status}).`);
  const { access_token: token } = await tokenResponse.json() as { access_token?: string };
  if (!token) throw new Error('Discord returned no access token.');
  const response = await fetcher(`https://discord.com/api/v10/applications/${encodeURIComponent(clientId)}/commands`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify([challengeCommand]),
  });
  if (!response.ok) throw new Error(`Discord rejected the command registration (HTTP ${response.status}): ${(await response.text()).slice(0, 500)}`);
}
