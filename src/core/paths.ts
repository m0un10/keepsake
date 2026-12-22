import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Everything keepsake owns lives under one directory. Override with KEEPSAKE_HOME. */
export function home(): string {
  return process.env.KEEPSAKE_HOME || join(homedir(), '.keepsake');
}

export function ensureHome(): string {
  const dir = home();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export const dbPath = () => join(home(), 'keepsake.db');
export const configPath = () => join(home(), 'config.json');
export const secretsDir = () => join(home(), 'secrets');
export const blobsDir = () => join(home(), 'blobs');
export const logsDir = () => join(home(), 'logs');
