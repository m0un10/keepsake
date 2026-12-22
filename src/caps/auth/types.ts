import type { SourceConfig } from '../../core/config.ts';
import type { Logger } from '../../core/log.ts';
import type { SecretStore } from '../../core/secrets.ts';

/** What every auth strategy is handed: where its secrets live and how to talk to the human. */
export interface AuthEnv {
  source: string;
  title: string;
  secrets: SecretStore;
  config: SourceConfig;
  log: Logger;
  /** Open a URL in the user's browser (prints it when there is none). */
  openUrl(url: string): void;
  /** Login flags from the CLI: `keep auth <id> --set key=value`. */
  options?: Record<string, string>;
}

export interface AuthStatus {
  ok: boolean;
  /** One line: what is wrong, in plain words. */
  reason?: string;
  /** The command or step that fixes it. */
  fix?: string;
  identity?: string;
  expiresAt?: string;
}

export interface AuthStrategy {
  kind: 'browser-cookies' | 'oauth-pkce' | 'token' | 'none';
  /** For the storefront and `keep status`: "browser cookies, read on every run". */
  describe: string;
  /** Interactive set-up (`keep auth <id>`). */
  login(env: AuthEnv): Promise<AuthStatus>;
  /** Local, cheap: is there a credential that could work? No network unless unavoidable. */
  check(env: AuthEnv): Promise<AuthStatus>;
  /** Headers to put on every request to the source. */
  headers(env: AuthEnv): Promise<Record<string, string>>;
  /** Called once on a 401/403 before the request is retried. Return false if nothing changed. */
  refresh?(env: AuthEnv): Promise<boolean>;
}

export class AuthRequiredError extends Error {
  constructor(message: string, readonly fix?: string) {
    super(fix ? `${message}\nFix: ${fix}` : message);
    this.name = 'AuthRequiredError';
  }
}

export const noAuth: AuthStrategy = {
  kind: 'none',
  describe: 'no sign-in',
  login: async () => ({ ok: true }),
  check: async () => ({ ok: true }),
  headers: async () => ({}),
};
