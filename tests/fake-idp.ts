import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { OidcProvider } from '../server/oidc';

export type TokenFault = 'audience' | 'issuer' | 'signature' | 'expired' | 'no-subject' | 'no-id-token' | 'http-error';

/** A local OpenID Provider that issues signed ID tokens for the authorization code flow with PKCE. */
export type FakeIdp = {
  provider: OidcProvider;
  /** Simulates the user approving the request at the authorization endpoint and returns the callback query. */
  approve(authorizationUrl: string, subject: string): URLSearchParams;
  /** Makes the next token response fail in the given way. */
  failNextToken(fault: TokenFault): void;
  close(): Promise<void>;
};

const clientId = 'test-client', clientSecret = 'test-secret';

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
}

export async function startFakeIdp(): Promise<FakeIdp> {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const unrelated = await generateKeyPair('RS256');
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }] };
  const grants = new Map<string, { challenge: string; subject: string }>();
  let fault: TokenFault | undefined;
  let issuer = '';

  const server: Server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const path = new URL(req.url || '/', issuer).pathname;
    if (path === '/.well-known/openid-configuration') {
      return reply(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (path === '/keys') return reply(200, jwks);
    if (path === '/token' && req.method === 'POST') {
      const form = await readForm(req);
      const expected = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
      const grant = grants.get(form.get('code') ?? '');
      grants.delete(form.get('code') ?? '');
      const verifier = form.get('code_verifier') ?? '';
      if (req.headers.authorization !== expected || form.get('grant_type') !== 'authorization_code' || !grant ||
          createHash('sha256').update(verifier).digest('base64url') !== grant.challenge) {
        return reply(400, { error: 'invalid_grant' });
      }
      const failure = fault;
      fault = undefined;
      if (failure === 'http-error') return reply(500, { error: 'server_error' });
      if (failure === 'no-id-token') return reply(200, { access_token: 'unused', token_type: 'Bearer' });
      const now = Math.floor(Date.now() / 1000);
      const token = new SignJWT(failure === 'no-subject' ? {} : { sub: grant.subject })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(failure === 'issuer' ? 'https://elsewhere.example' : issuer)
        .setAudience(failure === 'audience' ? 'another-client' : clientId)
        .setIssuedAt(now - 120)
        .setExpirationTime(failure === 'expired' ? now - 90 : now + 300);
      return reply(200, { access_token: 'unused', token_type: 'Bearer', id_token: await token.sign(failure === 'signature' ? unrelated.privateKey : privateKey) });
    }
    reply(404, { error: 'not_found' });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    provider: { id: 'discord', name: 'Discord', issuer, clientId, clientSecret },
    approve(authorizationUrl, subject) {
      const url = new URL(authorizationUrl);
      const code = `code-${grants.size}-${Math.random().toString(36).slice(2)}`;
      grants.set(code, { challenge: url.searchParams.get('code_challenge') ?? '', subject });
      return new URLSearchParams({ code, state: url.searchParams.get('state') ?? '', iss: issuer });
    },
    failNextToken(next) { fault = next; },
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
