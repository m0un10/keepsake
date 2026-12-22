/**
 * ~/.keepsake/config.json: the few settings a host needs. Everything has a
 * default, so a missing file is a valid config.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { configPath, ensureHome } from './paths.ts';

export interface SourceConfig {
  /** Override the source's default schedule ("19:10"), or "off". */
  schedule?: string;
  /** Free-form settings a source's auth strategy reads (client ids, browser, profile). */
  [key: string]: unknown;
}

export interface Config {
  /** Port for `keep serve`. */
  port: number;
  /** Interface to bind. 127.0.0.1 on a host; 0.0.0.0 inside a container. */
  host: string;
  /** Path prefix when served under a sub-path. Empty for the root. */
  basePath: string;
  /** Slack incoming-webhook URL for scheduler alerts. */
  slackWebhook?: string;
  /** Minutes a scheduled sync may run before it stops itself. */
  maxMinutes: number;
  sources: Record<string, SourceConfig>;
}

export const DEFAULT_CONFIG: Config = {
  port: 4340,
  host: '127.0.0.1',
  basePath: '',
  maxMinutes: 20,
  sources: {},
};

export function loadConfig(): Config {
  let file: Partial<Config> = {};
  if (existsSync(configPath())) {
    try {
      file = JSON.parse(readFileSync(configPath(), 'utf8'));
    } catch (err) {
      throw new Error(`Could not read ${configPath()}: ${(err as Error).message}`);
    }
  }
  const env = process.env;
  return {
    ...DEFAULT_CONFIG,
    ...file,
    port: Number(env.KEEPSAKE_PORT) || file.port || DEFAULT_CONFIG.port,
    host: env.KEEPSAKE_HOST || file.host || DEFAULT_CONFIG.host,
    basePath: normalizeBase(env.KEEPSAKE_BASE_PATH ?? file.basePath ?? ''),
    slackWebhook: env.KEEPSAKE_SLACK_WEBHOOK || file.slackWebhook,
    sources: file.sources ?? {},
  };
}

export function saveConfig(config: Config): void {
  ensureHome();
  const { port, host, basePath, slackWebhook, maxMinutes, sources } = config;
  writeFileSync(configPath(), `${JSON.stringify({ port, host, basePath, slackWebhook, maxMinutes, sources }, null, 2)}\n`, { mode: 0o600 });
}

export function normalizeBase(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}
