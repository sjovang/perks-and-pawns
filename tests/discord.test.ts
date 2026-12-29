import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { challengeCommand, discordPublicKey, handleInteraction, registerCommands, verifyDiscordRequest, type InteractionHooks } from '../server/discord';

const keys = generateKeyPairSync('ed25519');
const hex = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
const now = 1_800_000_000_000;
const stamp = String(now / 1000);
const signed = (body: string, timestamp = stamp, key = keys.privateKey) => sign(null, Buffer.from(timestamp + body), key).toString('hex');

describe('Discord request signatures', () => {
  const key = discordPublicKey(hex);

  it('accepts only an Ed25519 signature over the timestamp and the exact body', () => {
    const body = '{"type":1}';
    expect(verifyDiscordRequest(key, signed(body), stamp, body, now)).toBe(true);
    expect(verifyDiscordRequest(key, signed(body), stamp, '{"type":2}', now)).toBe(false);
    expect(verifyDiscordRequest(key, signed(body, String(now / 1000 + 1)), stamp, body, now)).toBe(false);
    expect(verifyDiscordRequest(key, signed(body, stamp, generateKeyPairSync('ed25519').privateKey), stamp, body, now)).toBe(false);
  });

  it('refuses missing, malformed and stale headers', () => {
    const body = '{}';
    expect(verifyDiscordRequest(key, undefined, stamp, body, now)).toBe(false);
    expect(verifyDiscordRequest(key, signed(body), undefined, body, now)).toBe(false);
    expect(verifyDiscordRequest(key, 'zz', stamp, body, now)).toBe(false);
    const old = String(now / 1000 - 301);
    expect(verifyDiscordRequest(key, signed(body, old), old, body, now)).toBe(false);
  });

  it('rejects a public key that is not 32 bytes of hex', () => {
    expect(() => discordPublicKey('abc')).toThrow(/64-character hex/);
  });
});

describe('/challenge interactions', () => {
  const hooks = (allow = true) => ({
    allow: vi.fn(() => allow),
    create: vi.fn(async () => 'challenge-id-123456'),
    link: (id: string) => `https://play.example/?challenge=${id}`,
  }) satisfies InteractionHooks;
  const command = (host: string, opponent: string, bot = false) => ({
    type: 2, user: { id: host },
    data: { name: 'challenge', options: [{ name: 'opponent', type: 6, value: opponent }], resolved: { users: { [opponent]: { id: opponent, bot } } } },
  });

  it('answers Discord’s endpoint check', async () => {
    expect(await handleInteraction({ type: 1 }, hooks())).toEqual({ type: 1 });
  });

  it('posts a visible challenge that mentions only the opponent and links to the challenge', async () => {
    const h = hooks();
    const response = await handleInteraction(command('111', '222'), h) as { type: number; data: Record<string, unknown> };
    expect(h.create).toHaveBeenCalledWith({ host: '111', opponent: '222' });
    expect(response.type).toBe(4);
    expect(response.data.flags).toBeUndefined();
    expect(response.data.content).toContain('<@111> challenges <@222>');
    expect(response.data.allowed_mentions).toEqual({ users: ['222'] });
    expect(response.data.components).toEqual([{ type: 1, components: [{ type: 2, style: 5, label: 'Open challenge', url: 'https://play.example/?challenge=challenge-id-123456' }] }]);
  });

  it('reads the invoking user from a server member as well', async () => {
    const h = hooks();
    const { user, ...rest } = command('111', '222');
    await handleInteraction({ ...rest, member: { user } }, h);
    expect(h.create).toHaveBeenCalledWith({ host: '111', opponent: '222' });
  });

  it('privately refuses self, bot, missing and rate-limited challenges without recording them', async () => {
    for (const [body, h, text] of [
      [command('111', '111'), hooks(), 'yourself'],
      [command('111', '222', true), hooks(), 'Bots'],
      [{ type: 2, user: { id: '111' }, data: { name: 'challenge' } }, hooks(), 'Choose who'],
      [command('111', '222'), hooks(false), 'Wait a few minutes'],
      [{ type: 2, user: { id: '111' }, data: { name: 'other' } }, hooks(), 'isn’t supported'],
    ] as const) {
      const response = await handleInteraction(body, h) as { data: { flags: number; content: string } };
      expect(response.data.flags).toBe(64);
      expect(response.data.content).toContain(text);
      expect(h.create).not.toHaveBeenCalled();
    }
  });
});

describe('command registration', () => {
  it('registers a user-installed command for DMs with a client-credentials token', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/oauth2/token')) {
        expect(init?.headers).toMatchObject({ Authorization: `Basic ${Buffer.from('app:secret').toString('base64')}` });
        expect(String(init?.body)).toBe('grant_type=client_credentials&scope=applications.commands.update');
        return Response.json({ access_token: 'token' });
      }
      expect(String(url)).toBe('https://discord.com/api/v10/applications/app/commands');
      expect(init).toMatchObject({ method: 'PUT', headers: { Authorization: 'Bearer token' } });
      expect(JSON.parse(String(init?.body))).toEqual([challengeCommand]);
      return new Response('[]');
    });
    await registerCommands('app', 'secret', fetcher as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reports a refused registration', async () => {
    const fetcher = vi.fn(async () => new Response('nope', { status: 401 }));
    await expect(registerCommands('app', 'secret', fetcher as typeof fetch)).rejects.toThrow(/HTTP 401/);
  });
});
