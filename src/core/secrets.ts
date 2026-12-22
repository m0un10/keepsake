/**
 * Per-source credentials: ~/.keepsake/secrets/<source>.json, mode 0600.
 * Writes go through a unique temp file and a rename, so a crash mid-write
 * never leaves a half token behind (a rotated Spotify refresh token is
 * unrecoverable if lost).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { secretsDir } from './paths.ts';

export interface SecretStore {
  get<T = Record<string, unknown>>(source: string): T | null;
  set(source: string, value: unknown): void;
  delete(source: string): void;
}

export function fileSecretStore(dir = secretsDir()): SecretStore {
  const path = (source: string) => join(dir, `${source}.json`);
  return {
    get<T>(source: string): T | null {
      const p = path(source);
      if (!existsSync(p)) return null;
      try {
        return JSON.parse(readFileSync(p, 'utf8')) as T;
      } catch {
        return null;
      }
    },
    set(source, value) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${path(source)}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, path(source));
    },
    delete(source) {
      rmSync(path(source), { force: true });
    },
  };
}
