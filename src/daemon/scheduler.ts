/**
 * The nightly job, inside `keep serve`. Replaces theory-sync (launchd + bash)
 * and notetheory's cron entry. Once a minute it looks for sources whose time
 * has come today and runs them one at a time:
 *   - native sources sync, after an auth check gates them (a failed check
 *     alerts and skips: no hammering a site with a dead session);
 *   - legacy sources re-import from their old tool's store, after that tool's
 *     own nightly run.
 * A source rate-limited until later is left alone until the limit lifts.
 */
import { loadConfig } from '../core/config.ts';
import type { SourceDef } from '../core/define.ts';
import { LockedError } from '../core/lock.ts';
import type { Logger } from '../core/log.ts';
import { SOURCES } from '../core/registry.ts';
import { authEnvFor, runImport, runSync } from '../core/run.ts';
import { importTime } from '../core/status.ts';
import type { Store } from '../core/store.ts';
import { notify } from './notify.ts';

export interface Due {
  source: SourceDef;
  action: 'sync' | 'import';
  at: string;
}

const today = (d = new Date()) => d.toLocaleDateString('en-CA');
const hhmm = (d = new Date()) => d.toTimeString().slice(0, 5);

/** What should run now. Pure apart from the store reads, so it is testable with a fixed clock. */
export function dueNow(store: Store, now = new Date()): Due[] {
  const config = loadConfig();
  const due: Due[] = [];
  for (const source of SOURCES) {
    const mode = store.getMode(source.id);
    const override = config.sources[source.id]?.schedule;
    let action: Due['action'];
    let at: string | undefined;
    if (mode === 'legacy' && source.legacy) {
      action = 'import';
      at = importTime(source);
    } else if (mode === 'native') {
      if (override === 'off') continue;
      action = 'sync';
      at = typeof override === 'string' ? override : source.schedule?.daily;
    } else continue;
    if (!at || hhmm(now) < at) continue;
    if (store.getState<string>(source.id, `scheduler:${action}`) === today(now)) continue;
    const limited = store.getState<string>(source.id, 'rateLimitedUntil');
    if (action === 'sync' && limited && Date.parse(limited) > now.getTime()) continue;
    due.push({ source, action, at });
  }
  return due;
}

export function startScheduler(store: Store, log: Logger): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const job of dueNow(store)) await runJob(store, job, log);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, 60_000);
  setTimeout(tick, 5_000);
  return () => clearInterval(timer);
}

export async function runJob(store: Store, job: Due, log: Logger): Promise<void> {
  const { source, action } = job;
  const config = loadConfig();
  store.setState(source.id, `scheduler:${action}`, today());
  try {
    if (action === 'import') {
      const r = await runImport(source, { store, log });
      log.info(`${source.id}: imported from ${source.legacy?.project} (+${r.added} new, ${r.updated} changed)`);
      return;
    }
    const auth = await source.auth.check(authEnvFor(source, { log }));
    if (!auth.ok) {
      await notify(config, `:rotating_light: keepsake: ${source.title} needs you. ${auth.reason ?? ''}${auth.fix ? ` Fix: ${auth.fix}` : ''}`, log);
      return;
    }
    const r = await runSync(source, { store, log, maxMinutes: config.maxMinutes });
    log.info(`${source.id}: synced (+${r.added} new, ${r.updated} changed, ${r.stopReason ?? 'complete'})`);
    if (r.stopReason === 'rate-limited') await notify(config, `:hourglass: keepsake: ${source.title} is rate limited until ${r.rateLimitedUntil}.`, log);
  } catch (err) {
    if (err instanceof LockedError) {
      log.info(`${source.id}: already running elsewhere, skipped`);
      return;
    }
    await notify(config, `:warning: keepsake: ${source.title} ${action} failed: ${(err as Error).message.split('\n')[0]}`, log);
  }
}
