import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/core/db.ts';
import { silentLogger } from '../src/core/log.ts';
import type { SecretStore } from '../src/core/secrets.ts';
import { Store } from '../src/core/store.ts';

/** A fresh archive in a temp dir, and KEEPSAKE_HOME pointed at it so nothing touches ~/.keepsake. */
export function tempStore(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'keepsake-test-'));
  process.env.KEEPSAKE_HOME = dir;
  return new Store(open(join(dir, 'keepsake.db')));
}

export function memorySecrets(): SecretStore {
  const m = new Map<string, unknown>();
  return { get: <T>(k: string) => (m.get(k) as T) ?? null, set: (k, v) => void m.set(k, v), delete: (k) => void m.delete(k) };
}

export const quiet = silentLogger;
