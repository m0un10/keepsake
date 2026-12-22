/**
 * Lease locks, one per source, held in the archive itself so the CLI, the
 * daemon and a second terminal all see the same lock. A lease is renewed while
 * the holder runs; a holder that dies stops renewing and the lease lapses. A
 * dead holder on this host is detected at once by its pid.
 */
import { hostname } from 'node:os';
import type { DB } from './db.ts';

const TTL_MS = 90_000;
const RENEW_MS = 30_000;

export class LockedError extends Error {
  constructor(readonly source: string, readonly holder: string, readonly expiresAt: number) {
    super(`${source} is already syncing (held by ${holder}). Wait for it, or run \`keep status\` to see it.`);
    this.name = 'LockedError';
  }
}

export interface Lease {
  release(): void;
}

const me = () => `${process.pid}@${hostname()}`;

function holderAlive(holder: string): boolean {
  const [pid, host] = holder.split('@');
  if (host !== hostname()) return true; // cannot tell; trust the lease
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function acquire(db: DB, source: string, holder = me()): Lease {
  const now = Date.now();
  db.transaction(() => {
    const row = db.query<{ holder: string; expires_at: number }, [string]>('SELECT holder, expires_at FROM locks WHERE source = ?').get(source);
    if (row && row.holder !== holder && row.expires_at > now && holderAlive(row.holder)) {
      throw new LockedError(source, row.holder, row.expires_at);
    }
    db.query('INSERT INTO locks (source, holder, expires_at) VALUES (?, ?, ?) ON CONFLICT (source) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at')
      .run(source, holder, now + TTL_MS);
  }).immediate();

  const timer = setInterval(() => {
    db.query('UPDATE locks SET expires_at = ? WHERE source = ? AND holder = ?').run(Date.now() + TTL_MS, source, holder);
  }, RENEW_MS);
  timer.unref?.();

  return {
    release() {
      clearInterval(timer);
      db.query('DELETE FROM locks WHERE source = ? AND holder = ?').run(source, holder);
    },
  };
}

export function holderOf(db: DB, source: string): string | null {
  const row = db.query<{ holder: string; expires_at: number }, [string]>('SELECT holder, expires_at FROM locks WHERE source = ?').get(source);
  return row && row.expires_at > Date.now() && holderAlive(row.holder) ? row.holder : null;
}
