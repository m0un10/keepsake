/**
 * Auth strategy: the site's own session cookies, read from a signed-in
 * browser profile.
 *
 *   mode 'live'    read them fresh on every run (claude.ai, x.com): nothing is
 *                  stored, and a browser sign-in is picked up at once.
 *   mode 'capture' read them once, keep them in the secret store, and re-read
 *                  only when the site rejects them (sites that rotate cookies,
 *                  or that sign you out when hit from two places).
 *
 * Settings (config.sources.<id> or `keep auth <id> --set k=v`):
 *   browser   chrome | brave | edge | chromium | ... (default: first installed)
 *   profile   Chrome profile directory, "Default" or "Profile 2"
 *   cookie    a whole Cookie header, set by hand; skips the browser entirely
 */
import { browserUserDataDir, detectBrowser, getBrowser } from './browsers.ts';
import { CookieReadError, extractCookies } from './chrome-cookies.ts';
import { type AuthEnv, type AuthStatus, type AuthStrategy, AuthRequiredError } from './types.ts';

export interface BrowserCookiesOptions {
  /** The cookie domain, without a leading dot: "claude.ai". */
  domain: string;
  /** Cookies to send. */
  names: string[];
  /** Cookies without which the session cannot be valid. Defaults to all of `names`. */
  required?: string[];
  mode?: 'live' | 'capture';
  /** Where a human signs in, for error messages. */
  signInUrl: string;
}

interface Stored {
  cookie?: string;
  capturedAt?: string;
}

function setting(env: AuthEnv, key: string): string | undefined {
  const v = env.options?.[key] ?? env.config[key];
  return typeof v === 'string' && v ? v : undefined;
}

export function browserCookies(opts: BrowserCookiesOptions): AuthStrategy {
  const mode = opts.mode ?? 'live';
  const required = opts.required ?? opts.names;
  const fix = (env: AuthEnv) => `sign in at ${opts.signInUrl} in your browser, then run \`keep doctor ${env.source}\``;
  let live: string | undefined;

  function read(env: AuthEnv): string {
    const browserId = setting(env, 'browser');
    const browser = browserId ? getBrowser(browserId) : detectBrowser();
    const dir = setting(env, 'userDataDir') ?? browserUserDataDir(browser);
    if (!dir) throw new AuthRequiredError(`No ${browser.displayName} profile directory on this system.`, 'set one with `--set userDataDir=...`');
    const profile = setting(env, 'profile') ?? 'Default';
    let cookies: Map<string, string>;
    try {
      cookies = extractCookies(dir, profile, opts.domain, opts.names, browser);
    } catch (err) {
      if (err instanceof CookieReadError) throw new AuthRequiredError(err.message, fix(env));
      throw err;
    }
    const missing = required.filter((n) => !cookies.has(n));
    if (missing.length) {
      throw new AuthRequiredError(
        `${browser.displayName} profile "${profile}" has no ${missing.join(', ')} cookie for ${opts.domain}: not signed in there.`,
        fix(env),
      );
    }
    return [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async function cookie(env: AuthEnv, force = false): Promise<string> {
    const manual = setting(env, 'cookie') ?? env.secrets.get<Stored>(env.source)?.cookie;
    if (mode === 'capture' && manual && !force) return manual;
    if (mode === 'live' && setting(env, 'cookie')) return setting(env, 'cookie')!;
    if (mode === 'live' && live && !force) return live;
    const value = read(env);
    if (mode === 'capture') env.secrets.set(env.source, { cookie: value, capturedAt: new Date().toISOString() } satisfies Stored);
    else live = value;
    return value;
  }

  return {
    kind: 'browser-cookies',
    describe: mode === 'live' ? 'browser cookies, read on every run' : 'browser cookies, captured once and kept',
    async login(env) {
      const manual = env.options?.cookie;
      if (manual) {
        env.secrets.set(env.source, { cookie: manual, capturedAt: new Date().toISOString() } satisfies Stored);
        return { ok: true };
      }
      live = undefined;
      await cookie(env, true);
      return { ok: true };
    },
    async check(env): Promise<AuthStatus> {
      try {
        await cookie(env);
        return { ok: true };
      } catch (err) {
        const e = err as AuthRequiredError;
        return { ok: false, reason: e.message.split('\nFix:')[0], fix: e.fix ?? fix(env) };
      }
    },
    async headers(env) {
      return { cookie: await cookie(env) };
    },
    async refresh(env) {
      if (setting(env, 'cookie')) return false;
      const before = mode === 'live' ? live : env.secrets.get<Stored>(env.source)?.cookie;
      live = undefined;
      return (await cookie(env, true)) !== before;
    },
  };
}
