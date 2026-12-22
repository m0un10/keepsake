/**
 * Running a source: build its SyncContext, hold its lease, record the run.
 * The CLI, the scheduler and the tests all come through here.
 */
import type { AuthEnv, AuthStrategy } from '../caps/auth/types.ts';
import { createHttpClient, type FetchFn, RateLimitedError } from '../caps/http/client.ts';
import { loadConfig, type Config } from './config.ts';
import type { ItemInput, LegacyContext, SourceDef, SyncContext, SyncOutcome } from './define.ts';
import { acquire } from './lock.ts';
import { type Logger, stderrLogger } from './log.ts';
import { fileSecretStore, type SecretStore } from './secrets.ts';
import { Store, uidOf } from './store.ts';

export interface RunEnv {
  store: Store;
  config?: Config;
  secrets?: SecretStore;
  log?: Logger;
  /** Replaces the network; tests pass a cassette replay. */
  fetch?: FetchFn;
  signal?: AbortSignal;
  /** CLI flags for `keep auth`. */
  authOptions?: Record<string, string>;
  /** Replaces the source's own auth; tests pass noAuth alongside a cassette. */
  auth?: AuthStrategy;
}

export function authEnvFor(source: SourceDef, env: Omit<RunEnv, 'store'>): AuthEnv {
  const config = env.config ?? loadConfig();
  return {
    source: source.id,
    title: source.title,
    secrets: env.secrets ?? fileSecretStore(),
    config: config.sources[source.id] ?? {},
    log: env.log ?? stderrLogger(source.id),
    options: env.authOptions,
    openUrl(url) {
      process.stderr.write(`\nOpen this URL to sign in:\n  ${url}\n\n`);
      const opener = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : undefined;
      if (opener) {
        try {
          Bun.spawn([opener, url], { stdout: 'ignore', stderr: 'ignore' });
        } catch {}
      }
    },
  };
}

export class LegacyModeError extends Error {
  constructor(source: SourceDef) {
    super(
      `${source.id} is still fed from ${source.legacy?.project ?? 'its old tool'} (mode: legacy), so keepsake does not sync it itself.\n` +
        `Run \`keep import legacy ${source.id}\` to refresh it, or \`keep cutover ${source.id}\` to switch it to keepsake.`,
    );
    this.name = 'LegacyModeError';
  }
}

export interface SyncResult extends SyncOutcome {
  runId: number;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  requests: number;
}

export async function runSync(source: SourceDef, env: RunEnv & { full?: boolean; maxMinutes?: number; ignoreMode?: boolean }): Promise<SyncResult> {
  const { store } = env;
  const mode = store.getMode(source.id);
  if (mode === 'legacy' && !env.ignoreMode) throw new LegacyModeError(source);
  const log = env.log ?? stderrLogger(source.id);
  const lease = acquire(store.db, source.id);
  const runId = store.startRun(source.id, 'sync');
  const deadline = env.maxMinutes ? Date.now() + env.maxMinutes * 60_000 : Infinity;
  const controller = new AbortController();
  env.signal?.addEventListener('abort', () => controller.abort());
  const authEnv = authEnvFor(source, { ...env, log });
  const http = createHttpClient({
    who: source.title,
    baseUrl: source.http?.baseUrl,
    minIntervalMs: source.http?.minIntervalMs,
    maxRateLimitWaitMs: source.http?.maxRateLimitWaitMs,
    auth: env.auth ?? source.auth,
    authEnv,
    signal: controller.signal,
    fetch: env.fetch,
    log: (line) => log.info(line),
  });
  const totals = { added: 0, updated: 0, unchanged: 0, removed: 0 };
  const ctx: SyncContext = {
    source: source.id,
    full: env.full ?? false,
    signal: controller.signal,
    http,
    state: {
      get: (key) => store.getState(source.id, key),
      set: (key, value) => store.setState(source.id, key, value),
    },
    upsert(items: ItemInput[]) {
      for (const item of items) assertKind(source, item.kind);
      const r = store.upsert(source.id, 'native', runId, items);
      totals.added += r.added;
      totals.updated += r.updated;
      totals.unchanged += r.unchanged;
      return r;
    },
    existing: {
      get: (kind, id) => store.existing(source.id, kind, id),
      all: (kind) => store.allExisting(source.id, kind),
    },
    setEdges(from, rel, to) {
      store.setEdges(source.id, uidOf(source.id, from.kind, from.id), rel, to.map((t) => uidOf(source.id, t.kind, t.id)));
    },
    tombstoneUnseen(kind) {
      if (!ctx.full) throw new Error(`tombstoneUnseen(${kind}) needs a full pass; a partial run cannot tell removed from not-yet-seen.`);
      const n = store.tombstoneUnseen(source.id, kind, runId);
      totals.removed += n;
      return n;
    },
    outOfTime: () => controller.signal.aborted || Date.now() > deadline,
    log,
    progress: (line) => log.info(line),
  };

  try {
    const outcome = (await source.sync(ctx)) ?? {};
    if (outcome.rateLimitedUntil) store.setState(source.id, 'rateLimitedUntil', outcome.rateLimitedUntil);
    if (mode === 'off') store.setMode(source.id, 'native');
    store.finishRun(runId, { status: 'ok', stopReason: outcome.stopReason ?? 'complete', ...totals });
    return { runId, ...totals, ...outcome, requests: http.requests };
  } catch (err) {
    if (err instanceof RateLimitedError) {
      store.setState(source.id, 'rateLimitedUntil', err.resumeAt.toISOString());
      store.finishRun(runId, { status: 'ok', stopReason: 'rate-limited', ...totals });
      return { runId, ...totals, stopReason: 'rate-limited', rateLimitedUntil: err.resumeAt.toISOString(), warnings: [err.message], requests: http.requests };
    }
    store.finishRun(runId, { status: 'failed', error: (err as Error).message, ...totals });
    throw err;
  } finally {
    lease.release();
  }
}

export async function runImport(source: SourceDef, env: RunEnv & { dir?: string }): Promise<{ counts: Record<string, number>; added: number; updated: number; unchanged: number }> {
  if (!source.legacy) throw new Error(`${source.id} has no legacy store to import.`);
  const { store } = env;
  const log = env.log ?? stderrLogger(source.id);
  const lease = acquire(store.db, source.id);
  const runId = store.startRun(source.id, 'import');
  const totals = { added: 0, updated: 0, unchanged: 0 };
  const ctx: LegacyContext = {
    dir: env.dir ?? legacyDir(source),
    upsert(items) {
      for (const item of items) assertKind(source, item.kind);
      const r = store.upsert(source.id, 'legacy', runId, items);
      totals.added += r.added;
      totals.updated += r.updated;
      totals.unchanged += r.unchanged;
      return r;
    },
    setEdges(from, rel, to) {
      store.setEdges(source.id, uidOf(source.id, from.kind, from.id), rel, to.map((t) => uidOf(source.id, t.kind, t.id)));
    },
    log,
  };
  try {
    const { counts } = await source.legacy.import(ctx);
    if (store.getMode(source.id) === 'off') store.setMode(source.id, 'legacy');
    store.finishRun(runId, { status: 'ok', stopReason: 'complete', ...totals });
    return { counts, ...totals };
  } catch (err) {
    store.finishRun(runId, { status: 'failed', error: (err as Error).message, ...totals });
    throw err;
  } finally {
    lease.release();
  }
}

export function legacyDir(source: SourceDef): string {
  const l = source.legacy!;
  const fromEnv = l.dirEnv ? process.env[l.dirEnv] : undefined;
  return fromEnv || `${process.env.HOME}/${l.dir}`;
}

function assertKind(source: SourceDef, kind: string) {
  if (!(kind in source.kinds)) throw new Error(`${source.id} wrote kind "${kind}", which its definition does not declare.`);
}
