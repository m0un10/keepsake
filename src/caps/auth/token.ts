/**
 * Auth strategy: a static API token (Notion integration tokens, GitHub
 * personal access tokens). Taken from `keep auth <id> --set token=...`, else
 * from the first of `env` that is set.
 */
import type { AuthEnv, AuthStatus, AuthStrategy } from './types.ts';
import { AuthRequiredError } from './types.ts';

export interface TokenOptions {
  env?: string[];
  /** Header name and value template; {token} is replaced. */
  header?: string;
  format?: string;
  /** Where the human creates one. */
  createUrl: string;
}

export function token(opts: TokenOptions): AuthStrategy {
  const header = opts.header ?? 'authorization';
  const format = opts.format ?? 'Bearer {token}';
  const get = (env: AuthEnv): string => {
    const stored = env.secrets.get<{ token?: string }>(env.source)?.token;
    const fromEnv = (opts.env ?? []).map((k) => process.env[k]).find(Boolean);
    const t = stored ?? fromEnv;
    if (!t) throw new AuthRequiredError(`No ${env.title} token.`, `create one at ${opts.createUrl}, then run \`keep auth ${env.source} --set token=<token>\``);
    return t;
  };
  return {
    kind: 'token',
    describe: 'an API token you create',
    async login(env) {
      const t = env.options?.token;
      if (!t) throw new AuthRequiredError(`Pass the token: \`keep auth ${env.source} --set token=<token>\`.`, `create one at ${opts.createUrl}`);
      env.secrets.set(env.source, { token: t });
      return { ok: true };
    },
    async check(env): Promise<AuthStatus> {
      try {
        get(env);
        return { ok: true };
      } catch (err) {
        const e = err as AuthRequiredError;
        return { ok: false, reason: e.message.split('\nFix:')[0], fix: e.fix };
      }
    },
    async headers(env) {
      return { [header]: format.replace('{token}', get(env)) };
    },
  };
}
