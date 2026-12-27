import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export type OidcProvider = { id: string; name: string; issuer: string; clientId: string; clientSecret: string };
export type AuthConfig = { publicUrl: URL; providers: OidcProvider[] };

const DISCORD_ISSUER = 'https://discord.com';
const REQUEST_TIMEOUT_MS = 8000;
const METADATA_TTL_MS = 60 * 60 * 1000;

const isLoopback = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

/** Endpoints must use TLS; plain HTTP is accepted only for loopback addresses (local development and tests). */
function requireSecureUrl(value: string, what: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${what} is not a valid URL.`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url))) throw new Error(`${what} must use https.`);
  return url;
}

/**
 * Reads the sign-in configuration from the environment. Discord is enabled by DISCORD_CLIENT_ID and
 * DISCORD_CLIENT_SECRET. PUBLIC_URL is the address players use to reach this server; it fixes the redirect URI
 * registered with the provider and defaults to http://localhost:<port> in development.
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv, defaults: { port: number; dev: boolean }): AuthConfig {
  const clientId = env.DISCORD_CLIENT_ID?.trim(), clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
  if (!!clientId !== !!clientSecret) throw new Error('Set both DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET, or neither.');
  const configured = env.PUBLIC_URL?.trim() || (defaults.dev ? `http://localhost:${defaults.port}` : '');
  if (!configured) {
    if (clientId) throw new Error('Set PUBLIC_URL to the address players use to reach this server, for example https://example.com.');
    return { publicUrl: new URL('http://localhost'), providers: [] };
  }
  const publicUrl = new URL(requireSecureUrl(configured, 'PUBLIC_URL').origin);
  const providers: OidcProvider[] = clientId && clientSecret
    ? [{ id: 'discord', name: 'Discord', issuer: DISCORD_ISSUER, clientId, clientSecret }]
    : [];
  return { publicUrl, providers };
}

export class OidcError extends Error {
  constructor(message: string, readonly denied = false) { super(message); }
}

type Metadata = {
  authorizationEndpoint: URL;
  tokenEndpoint: URL;
  issuerParameterRequired: boolean;
  keys: ReturnType<typeof createRemoteJWKSet>;
};

const base64url = (bytes: Buffer) => bytes.toString('base64url');
const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * OpenID Connect relying party for the authorization code flow with PKCE. Only the verified subject
 * identifier is read from the ID token; the access token is never used or kept.
 */
export class OidcClient {
  private metadata?: { loaded: number; value: Metadata };

  constructor(readonly provider: OidcProvider, private readonly redirectUri: string) {}

  /**
   * Starts a sign-in. The returned cookie value binds the request to this browser: it carries the state and the
   * PKCE verifier and must be presented again at the callback.
   */
  async begin(): Promise<{ url: string; cookie: string }> {
    const { authorizationEndpoint } = await this.discover();
    const state = base64url(randomBytes(24)), verifier = base64url(randomBytes(32));
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.provider.clientId,
      redirect_uri: this.redirectUri,
      scope: 'openid',
      state,
      code_challenge: base64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    }).toString();
    return { url: url.toString(), cookie: `${state}.${verifier}` };
  }

  /** Validates the callback and returns the verified subject identifier. */
  async complete(params: URLSearchParams, cookie: string | undefined): Promise<string> {
    const [state, verifier] = cookie?.split('.') ?? [];
    if (!state || !verifier) throw new OidcError('The sign-in request was not started in this browser.');
    const returned = params.get('state');
    if (!returned || !sameSecret(returned, state)) throw new OidcError('The sign-in state did not match.');
    const error = params.get('error');
    if (error) throw new OidcError(`The provider returned ${/^[a-z_]{1,40}$/.test(error) ? error : 'an error'}.`, error === 'access_denied');
    const code = params.get('code');
    if (!code) throw new OidcError('The provider did not return an authorization code.');

    const metadata = await this.discover();
    // RFC 9207: reject responses from a different authorization server.
    const issuer = params.get('iss');
    if (issuer ? issuer !== this.provider.issuer : metadata.issuerParameterRequired) throw new OidcError('The sign-in response came from an unexpected issuer.');

    const idToken = await this.exchange(metadata, code, verifier);
    let subject: unknown;
    try {
      ({ payload: { sub: subject } } = await jwtVerify(idToken, metadata.keys, {
        issuer: this.provider.issuer,
        audience: this.provider.clientId,
        algorithms: ['RS256', 'ES256'],
        clockTolerance: 60,
      }));
    } catch (cause) {
      throw new OidcError(`The ID token was rejected: ${cause instanceof Error ? cause.message : 'invalid token'}.`);
    }
    if (typeof subject !== 'string' || !subject || subject.length > 255) throw new OidcError('The ID token has no usable subject.');
    return subject;
  }

  private async exchange(metadata: Metadata, code: string, verifier: string): Promise<string> {
    const credentials = Buffer.from(`${encodeURIComponent(this.provider.clientId)}:${encodeURIComponent(this.provider.clientSecret)}`).toString('base64');
    let response: Response;
    try {
      response = await fetch(metadata.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', Authorization: `Basic ${credentials}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, code_verifier: verifier }),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new OidcError('The token endpoint could not be reached.');
    }
    if (!response.ok) throw new OidcError(`The token endpoint returned HTTP ${response.status}.`);
    const body = await response.json().catch(() => null) as { id_token?: unknown } | null;
    if (typeof body?.id_token !== 'string') throw new OidcError('The token response did not include an ID token.');
    return body.id_token;
  }

  private async discover(): Promise<Metadata> {
    if (this.metadata && Date.now() - this.metadata.loaded < METADATA_TTL_MS) return this.metadata.value;
    const { issuer } = this.provider;
    let document: Record<string, unknown>;
    try {
      const response = await fetch(`${issuer}/.well-known/openid-configuration`, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      document = await response.json();
    } catch {
      throw new OidcError('The provider configuration could not be loaded.');
    }
    if (document.issuer !== issuer) throw new OidcError('The provider configuration names a different issuer.');
    try {
      const endpoint = (name: string) => requireSecureUrl(String(document[name]), name);
      const value: Metadata = {
        authorizationEndpoint: endpoint('authorization_endpoint'),
        tokenEndpoint: endpoint('token_endpoint'),
        issuerParameterRequired: document.authorization_response_iss_parameter_supported === true,
        keys: createRemoteJWKSet(endpoint('jwks_uri'), { timeoutDuration: REQUEST_TIMEOUT_MS }),
      };
      this.metadata = { loaded: Date.now(), value };
      return value;
    } catch (cause) {
      throw new OidcError(`The provider configuration is unusable: ${cause instanceof Error ? cause.message : 'invalid'}.`);
    }
  }
}
