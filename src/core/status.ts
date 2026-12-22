/**
 * The fleet at a glance: what `keep status` prints, what /api/sources serves,
 * and what the storefront tiles read. Replaces the `theory` wrapper's
 * Label-scraping of each tool's `status` output.
 */
import { loadConfig } from './config.ts';
import type { SourceDef } from './define.ts';
import { holderOf } from './lock.ts';
import { SOURCES } from './registry.ts';
import { authEnvFor } from './run.ts';
import type { SourceMode, SourceStats, Store } from './store.ts';

export interface SourceStatus {
  id: string;
  title: string;
  mode: SourceMode;
  /** Where the data comes from right now. */
  feed: string;
  stats: SourceStats;
  lastSync: { at: string; status: string; stopReason: string | null; error: string | null } | null;
  lastImport: { at: string; status: string } | null;
  schedule: string;
  syncing: string | null;
  rateLimitedUntil: string | null;
  auth?: { ok: boolean; reason?: string; fix?: string; identity?: string };
}

export function scheduleOf(source: SourceDef, mode: SourceMode): string {
  const override = loadConfig().sources[source.id]?.schedule;
  if (mode === 'legacy') return `import daily ${importTime(source)}`;
  if (mode === 'off') return '-';
  if (override === 'off') return 'by hand';
  const at = override ?? source.schedule?.daily;
  return at ? `daily ${at}` : 'by hand';
}

/** Legacy imports run half an hour after the old nightly job (theory-sync, 19:10). */
export function importTime(source: SourceDef): string {
  const at = loadConfig().sources[source.id]?.importAt;
  return typeof at === 'string' ? at : '19:40';
}

export async function sourceStatus(store: Store, source: SourceDef, opts: { checkAuth?: boolean } = {}): Promise<SourceStatus> {
  const mode = store.getMode(source.id);
  const sync = store.lastRun(source.id, 'sync');
  const imp = store.lastRun(source.id, 'import');
  const status: SourceStatus = {
    id: source.id,
    title: source.title,
    mode,
    feed: mode === 'legacy' ? `${source.legacy?.project} (import)` : mode === 'native' ? 'keepsake' : 'not set up',
    stats: store.stats(source.id),
    lastSync: sync ? { at: sync.finished_at ?? sync.started_at, status: sync.status, stopReason: sync.stop_reason, error: sync.error } : null,
    lastImport: imp ? { at: imp.finished_at ?? imp.started_at, status: imp.status } : null,
    schedule: scheduleOf(source, mode),
    syncing: holderOf(store.db, source.id),
    rateLimitedUntil: (() => {
      const r = store.getState<string>(source.id, 'rateLimitedUntil');
      return r && Date.parse(r) > Date.now() ? r : null;
    })(),
  };
  if (opts.checkAuth) status.auth = await source.auth.check(authEnvFor(source, {}));
  return status;
}

export async function allStatus(store: Store, opts: { checkAuth?: boolean } = {}): Promise<SourceStatus[]> {
  return Promise.all(SOURCES.map((s) => sourceStatus(store, s, opts)));
}
