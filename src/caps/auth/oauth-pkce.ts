/**
 * Auth strategy: OAuth 2 authorization code + PKCE with a loopback redirect,
 * using an app the user registers themselves (bring-your-own client id, so no
 * secret ever ships in keepsake). Generalised from spottheory's spotify-auth
 * and tubetheory's google-auth, which were about half the same code.
 *
 * The refresh token is written back after every refresh before it is used:
 * Spotify rotates it, and a rotated token that is lost costs a fresh sign-in.
 */
import { createHash, randomBytes } from 'node:crypto';
import { type AuthEnv, type AuthStatus, type AuthStrategy, AuthRequiredError } from './types.ts';

export interface OAuthPkceOptions {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** Env var holding the client id when config has none (kept compatible with the old tools). */
  clientIdEnv?: string;
  /** Where the user registers an app. */
  appConsoleUrl: string;
  /** Loopback port registered as the app's redirect URI. */
  redirectPort: number;
  /** Extra authorize-URL params (Google wants access_type=offline). */
  extraAuthorizeParams?: Record<string, string>;
  /** Client secret env var, for providers whose "desktop" clients still need one (Google). */
  clientSecretEnv?: string;
}

export interface OAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  clientId: string;
  scopes: string;
  identity?: string;
}

const EXPIRY_SLACK_MS = 60_000;
const CALLBACK_TIMEOUT_MS = 5 * 60_000;

export function oauthPkce(opts: OAuthPkceOptions): AuthStrategy & { session(env: AuthEnv): Promise<OAuthSession> } {
  const redirectUri = (env: AuthEnv) => `http://127.0.0.1:${port(env)}/callback`;
  const port = (env: AuthEnv) => Number(env.options?.redirectPort ?? env.config.redirectPort) || opts.redirectPort;

  function clientId(env: AuthEnv): string {
    const id = env.options?.clientId ?? (env.config.clientId as string | undefined) ?? (opts.clientIdEnv ? process.env[opts.clientIdEnv] : undefined);
    if (!id) {
      throw new AuthRequiredError(
        `No ${env.title} client id configured.`,
        `create an app at ${opts.appConsoleUrl} with redirect URI ${redirectUri(env)}, then run \`keep auth ${env.source} --set clientId=<id>\``,
      );
    }
    return id;
  }

  const clientSecret = (env: AuthEnv) =>
    (env.options?.clientSecret ?? (env.config.clientSecret as string | undefined) ?? (opts.clientSecretEnv ? process.env[opts.clientSecretEnv] : undefined)) || undefined;

  async function token(env: AuthEnv, params: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in: number; scope?: string }> {
    const secret = clientSecret(env);
    const res = await fetch(opts.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(secret ? { ...params, client_secret: secret } : params).toString(),
    });
    const body = await res.text();
    if (!res.ok) {
      let detail = body.slice(0, 300);
      try {
        const j = JSON.parse(body);
        detail = j.error_description ?? j.error ?? detail;
      } catch {}
      throw new Error(`${env.title} token endpoint returned ${res.status}: ${detail}`);
    }
    return JSON.parse(body);
  }

  function save(env: AuthEnv, t: Awaited<ReturnType<typeof token>>, id: string, previous?: OAuthSession): OAuthSession {
    const session: OAuthSession = {
      ...previous,
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? previous?.refreshToken ?? '',
      expiresAt: new Date(Date.now() + t.expires_in * 1000).toISOString(),
      clientId: id,
      scopes: t.scope ?? previous?.scopes ?? opts.scopes.join(' '),
    };
    env.secrets.set(env.source, session);
    return session;
  }

  async function session(env: AuthEnv, force = false): Promise<OAuthSession> {
    const s = env.secrets.get<OAuthSession>(env.source);
    if (!s?.refreshToken) throw new AuthRequiredError(`No ${env.title} session.`, `run \`keep auth ${env.source}\``);
    if (!force && Date.parse(s.expiresAt) - EXPIRY_SLACK_MS > Date.now()) return s;
    try {
      return save(env, await token(env, { grant_type: 'refresh_token', refresh_token: s.refreshToken, client_id: s.clientId }), s.clientId, s);
    } catch (err) {
      throw new AuthRequiredError(`${env.title} token refresh failed: ${(err as Error).message}`, `run \`keep auth ${env.source}\``);
    }
  }

  return {
    kind: 'oauth-pkce',
    describe: 'OAuth with your own app, refreshed automatically',
    session: (env) => session(env),
    async login(env) {
      const id = clientId(env);
      const verifier = randomBytes(64).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const state = randomBytes(16).toString('base64url');
      const url = new URL(opts.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: id, response_type: 'code', redirect_uri: redirectUri(env), code_challenge_method: 'S256',
        code_challenge: challenge, scope: opts.scopes.join(' '), state, ...opts.extraAuthorizeParams,
      }).toString();

      const code = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => { server.stop(true); reject(new Error('Timed out waiting for the sign-in redirect (5 minutes).')); }, CALLBACK_TIMEOUT_MS);
        const done = (fn: () => void) => { clearTimeout(timer); setTimeout(() => server.stop(true), 100); fn(); };
        const page = (msg: string, status = 200) => new Response(`<!doctype html><title>keepsake</title><body style="font:16px system-ui;padding:3em"><h3>${msg}</h3>`, { status, headers: { 'content-type': 'text/html' } });
        const server = Bun.serve({
          hostname: '127.0.0.1',
          port: port(env),
          fetch(req) {
            const u = new URL(req.url);
            if (u.pathname !== '/callback') return new Response('not found', { status: 404 });
            const error = u.searchParams.get('error');
            if (error) { done(() => reject(new Error(`${env.title} sign-in failed: ${error}`))); return page(`Sign-in failed: ${error}`, 400); }
            if (u.searchParams.get('state') !== state) { done(() => reject(new Error('OAuth state mismatch, try again.'))); return page('State mismatch, try again.', 400); }
            const c = u.searchParams.get('code');
            if (!c) return page('No authorization code in the redirect.', 400);
            done(() => resolve(c));
            return page(`keepsake is connected to ${env.title}. You can close this tab.`);
          },
        });
        env.openUrl(url.toString());
      });

      const s = save(env, await token(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(env), client_id: id, code_verifier: verifier }), id);
      if (!s.refreshToken) throw new Error(`${env.title} did not return a refresh token; run \`keep auth ${env.source}\` again.`);
      return { ok: true, expiresAt: s.expiresAt };
    },
    async check(env): Promise<AuthStatus> {
      try {
        const s = await session(env);
        return { ok: true, identity: s.identity, expiresAt: s.expiresAt };
      } catch (err) {
        const e = err as AuthRequiredError;
        return { ok: false, reason: e.message.split('\nFix:')[0], fix: e.fix };
      }
    },
    async headers(env) {
      return { authorization: `Bearer ${(await session(env)).accessToken}` };
    },
    async refresh(env) {
      await session(env, true);
      return true;
    },
  };
}
