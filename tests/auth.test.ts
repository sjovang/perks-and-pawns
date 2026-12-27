import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAuthConfig, OidcClient, OidcError } from '../server/oidc';
import { isValidUsername } from '../src/username';
import { isUsernameAllowed } from '../server/username-policy';
import { startFakeIdp, type FakeIdp, type TokenFault } from './fake-idp';

describe('OpenID Connect sign-in', () => {
  let idp: FakeIdp;
  let client: OidcClient;
  beforeAll(async () => {
    idp = await startFakeIdp();
    client = new OidcClient(idp.provider, 'http://localhost:3000/api/auth/discord/callback');
  });
  afterAll(() => idp.close());

  async function start() {
    const { url, cookie } = await client.begin();
    return { url, cookie, state: new URL(url).searchParams.get('state')! };
  }

  it('asks only for the openid scope and uses PKCE with a state bound to the browser cookie', async () => {
    const { url, cookie, state } = await start();
    const query = new URL(url).searchParams;
    expect(url.startsWith(`${idp.provider.issuer}/authorize?`)).toBe(true);
    expect(Object.fromEntries(query)).toMatchObject({
      response_type: 'code', client_id: 'test-client', scope: 'openid', code_challenge_method: 'S256',
      redirect_uri: 'http://localhost:3000/api/auth/discord/callback',
    });
    expect(cookie.startsWith(`${state}.`)).toBe(true);
    expect(query.get('code_challenge')).not.toContain(cookie.split('.')[1]);
  });

  it('returns the verified subject after a complete code exchange', async () => {
    const { url, cookie } = await start();
    await expect(client.complete(idp.approve(url, 'discord-user-1'), cookie)).resolves.toBe('discord-user-1');
  });

  it('reports a cancelled authorization separately from failures', async () => {
    const { cookie, state } = await start();
    const denied = client.complete(new URLSearchParams({ error: 'access_denied', state, iss: idp.provider.issuer }), cookie);
    await expect(denied).rejects.toMatchObject({ denied: true });
  });

  it('rejects callbacks that are not bound to the browser that started them', async () => {
    const { url, cookie } = await start();
    const params = idp.approve(url, 'discord-user-1');
    await expect(client.complete(params, undefined)).rejects.toThrow(OidcError);
    const other = await start();
    await expect(client.complete(params, other.cookie)).rejects.toThrow('state');
    await expect(client.complete(new URLSearchParams({ ...Object.fromEntries(params), state: '' }), cookie)).rejects.toThrow('state');
    // Without the original PKCE verifier the provider refuses the code.
    await expect(client.complete(idp.approve(url, 'discord-user-1'), `${cookie.split('.')[0]}.${'x'.repeat(43)}`)).rejects.toThrow('HTTP 400');
  });

  it('rejects responses from a different issuer', async () => {
    const { url, cookie } = await start();
    const params = idp.approve(url, 'discord-user-1');
    params.set('iss', 'https://elsewhere.example');
    await expect(client.complete(params, cookie)).rejects.toThrow('issuer');
    params.delete('iss');
    await expect(client.complete(params, cookie)).rejects.toThrow('issuer');
  });

  it.each<[TokenFault, string]>([
    ['audience', 'ID token was rejected'],
    ['issuer', 'ID token was rejected'],
    ['signature', 'ID token was rejected'],
    ['expired', 'ID token was rejected'],
    ['no-subject', 'no usable subject'],
    ['no-id-token', 'did not include an ID token'],
    ['http-error', 'HTTP 500'],
  ])('rejects a token response with a bad %s', async (fault, message) => {
    const { url, cookie } = await start();
    idp.failNextToken(fault);
    await expect(client.complete(idp.approve(url, 'discord-user-1'), cookie)).rejects.toThrow(message);
  });
});

describe('sign-in configuration', () => {
  const dev = { port: 3000, dev: true }, production = { port: 3000, dev: false };

  it('enables no provider unless Discord credentials are set', () => {
    expect(loadAuthConfig({}, production).providers).toEqual([]);
    expect(loadAuthConfig({}, dev).providers).toEqual([]);
  });

  it('requires both Discord credentials and a public URL outside development', () => {
    expect(() => loadAuthConfig({ DISCORD_CLIENT_ID: 'id' }, dev)).toThrow('both');
    expect(() => loadAuthConfig({ DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'secret' }, production)).toThrow('PUBLIC_URL');
    const config = loadAuthConfig({ DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'secret', PUBLIC_URL: 'https://example.com/ignored/path' }, production);
    expect(config.publicUrl.origin).toBe('https://example.com');
    expect(config.providers).toEqual([{ id: 'discord', name: 'Discord', issuer: 'https://discord.com', clientId: 'id', clientSecret: 'secret' }]);
  });

  it('defaults to localhost in development and refuses insecure public URLs', () => {
    const credentials = { DISCORD_CLIENT_ID: 'id', DISCORD_CLIENT_SECRET: 'secret' };
    expect(loadAuthConfig(credentials, dev).publicUrl.origin).toBe('http://localhost:3000');
    expect(() => loadAuthConfig({ ...credentials, PUBLIC_URL: 'http://example.com' }, production)).toThrow('https');
  });
});

describe('usernames', () => {
  it.each(['abc123', 'Rook_Fan', 'knight-2', '9lives', 'a'.repeat(32)])('accepts %s', name => expect(isValidUsername(name)).toBe(true));
  it.each(['abcde', 'a'.repeat(33), '_leading', '-dash', 'has space', 'émile', 'name@example.com', '', 42, null])('rejects %s', name => expect(isValidUsername(name)).toBe(false));

  it.each([
    'fuckyou99', 'xX_fuck_Xx', 'sh1t_lord', 'f_u_c_k_u', 'fuuuuuck', 'fvck-off', 'BigAss', 'big_ass', 'ass69',
    'Hitler_Youth', 'h1tl3r_fan', 'xxnazixx', 'kkk_fan', 'x1488x', 'kys_now', 'kys99',
  ])('refuses %s', name => expect(isUsernameAllowed(name)).toBe(false));
  it.each([
    'Scunthorpe', 'assassin', 'Assassins_Creed', 'Dickens_fan', 'Dickson', 'Penistone_FC', 'shiitake_lord', 'Hancock_88', 'Cassidy', 'Massachusetts',
    'okysha', 'Magnus_Carlsen', 'Zugzwang', 'en_passant', 'queens_gambit', 'night_gambit', 'checkmate99',
  ])('allows %s', name => expect(isUsernameAllowed(name)).toBe(true));
});
