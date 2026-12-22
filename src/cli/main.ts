/**
 * `keep`: every command reads the registry, so a new source directory shows up
 * here (status, auth, sync, import, cutover) without touching this file.
 */
import { Command, Option } from 'commander';
import { existsSync } from 'node:fs';
import { loadConfig, saveConfig } from '../core/config.ts';
import { cutover, rollback } from '../core/cutover.ts';
import { open } from '../core/db.ts';
import type { SourceDef } from '../core/define.ts';
import { LockedError } from '../core/lock.ts';
import { stderrLogger } from '../core/log.ts';
import { dbPath, home } from '../core/paths.ts';
import { SOURCES, requireSource } from '../core/registry.ts';
import { authEnvFor, legacyDir, runImport, runSync } from '../core/run.ts';
import { allStatus, type SourceStatus } from '../core/status.ts';
import { Store } from '../core/store.ts';
import * as gatehouse from '../daemon/gatehouse.ts';
import { startScheduler } from '../daemon/scheduler.ts';
import * as service from '../daemon/service.ts';
import { VERSION } from '../version.ts';
import { serveWeb } from '../web/server.ts';
import { runInit } from './init.ts';
import { scaffoldSource } from './scaffold.ts';

const store = () => new Store(open());
const pick = (ids: string[]): SourceDef[] => (ids.length ? ids.map(requireSource) : SOURCES);

function parseSets(values: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const i = v.indexOf('=');
    if (i < 1) throw new Error(`--set takes key=value, got "${v}"`);
    out[v.slice(0, i)] = v.slice(i + 1);
  }
  return out;
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '-');

function printTable(rows: SourceStatus[]) {
  const head = ['SOURCE', 'FED BY', 'ITEMS', 'OLDEST', 'LAST RUN', 'SCHEDULE', 'AUTH'];
  const lines = rows.map((r) => {
    const last = r.mode === 'legacy' ? r.lastImport : r.lastSync;
    const lastText = r.syncing ? 'running now' : last ? `${day(last.at)} ${last.status}` : 'never';
    const auth = r.auth ? (r.auth.ok ? 'ok' : `BROKEN: ${r.auth.reason ?? ''}`) : '';
    return [r.id, r.feed, r.stats.items.toLocaleString(), day(r.stats.oldest), lastText, r.rateLimitedUntil ? `limited to ${r.rateLimitedUntil.slice(11, 16)}` : r.schedule, auth];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i].length)));
  console.log(head.map((h, i) => pad(h, widths[i])).join('  '));
  for (const l of lines) console.log(l.map((c, i) => pad(c, widths[i])).join('  ').trimEnd());
}

export function buildCli(): Command {
  const program = new Command('keep')
    .description('Keep your own copy of what you saved, liked and said on the services you use.')
    .version(VERSION, '-v, --version');

  program
    .command('status', { isDefault: true })
    .description('every source at a glance')
    .option('--check', 'also check each sign-in (slower; may touch the keychain)')
    .option('--json', 'machine-readable')
    .action(async (o) => {
      if (!existsSync(dbPath())) {
        console.log(`No archive yet at ${home()}. Run \`keep init\` to set one up.`);
        return;
      }
      const rows = await allStatus(store(), { checkAuth: o.check });
      if (o.json) console.log(JSON.stringify(rows, null, 2));
      else printTable(rows);
    });

  program
    .command('init')
    .description('set up keepsake on this machine: archive, sources, sign-ins, service')
    .option('-y, --yes', 'accept every default without asking')
    .action(async (o) => runInit({ yes: o.yes }));

  program
    .command('sources')
    .description('the sources this build knows')
    .option('--json', 'machine-readable')
    .action((o) => {
      const rows = SOURCES.map((s) => ({ id: s.id, title: s.title, site: s.site, auth: s.auth.describe, kinds: Object.keys(s.kinds), legacy: s.legacy?.project ?? null, hostOnly: !!s.hostOnly }));
      if (o.json) console.log(JSON.stringify(rows, null, 2));
      else for (const r of rows) console.log(`${pad(r.id, 12)} ${pad(r.title, 12)} ${pad(r.auth, 44)} ${r.legacy ? `replaces ${r.legacy}` : ''}`);
    });

  program
    .command('auth <source>')
    .description('sign in to a source (opens a browser for OAuth sources)')
    .option('--set <key=value...>', 'settings for the sign-in: clientId=..., browser=brave, profile="Profile 2", token=..., cookie=...')
    .action(async (id, o) => {
      const source = requireSource(id);
      const options = parseSets(o.set);
      const config = loadConfig();
      // Non-secret settings persist in config, so the scheduler sees them too.
      const persist = Object.fromEntries(Object.entries(options).filter(([k]) => !['token', 'cookie', 'clientSecret'].includes(k)));
      if (Object.keys(persist).length) {
        config.sources[source.id] = { ...config.sources[source.id], ...persist };
        saveConfig(config);
      }
      const r = await source.auth.login(authEnvFor(source, { config, authOptions: options }));
      console.log(r.ok ? `${source.title}: signed in.` : `${source.title}: ${r.reason}`);
      if (!r.ok) process.exitCode = 1;
    });

  program
    .command('doctor [sources...]')
    .description('check sign-ins; exits 1 when one needs a human')
    .option('--json', 'machine-readable')
    .action(async (ids: string[], o) => {
      let broken = 0;
      const results = [];
      for (const s of pick(ids)) {
        const r = await s.auth.check(authEnvFor(s, {}));
        if (!r.ok) broken++;
        results.push({ source: s.id, ...r });
        if (!o.json) console.log(`${r.ok ? 'ok    ' : 'BROKEN'} ${pad(s.id, 10)} ${r.ok ? (r.identity ?? s.auth.describe) : `${r.reason}${r.fix ? `\n       fix: ${r.fix}` : ''}`}`);
      }
      if (o.json) console.log(JSON.stringify(results, null, 2));
      if (broken) process.exitCode = 1;
    });

  program
    .command('sync [sources...]')
    .description('fetch what is new (all native sources when none named)')
    .option('--full', 'a full pass: re-read everything and record removals')
    .option('--max-minutes <n>', 'stop after this long', (v) => Number(v))
    .action(async (ids: string[], o) => {
      const st = store();
      const targets = ids.length ? pick(ids) : SOURCES.filter((s) => st.getMode(s.id) === 'native');
      if (!targets.length) console.log('No source syncs natively yet. Name one (`keep sync spotify`) or see `keep status`.');
      for (const s of targets) {
        try {
          const r = await runSync(s, { store: st, full: o.full, maxMinutes: o.maxMinutes ?? loadConfig().maxMinutes, log: stderrLogger(s.id) });
          console.log(`${s.id}: +${r.added} new, ${r.updated} changed, ${r.removed} removed (${r.stopReason ?? 'complete'}, ${r.requests} requests)`);
          for (const w of r.warnings ?? []) console.log(`  warning: ${w}`);
        } catch (err) {
          console.error(`${s.id}: ${(err as Error).message}`);
          process.exitCode = err instanceof LockedError ? 3 : 1;
        }
      }
    });

  program
    .command('search <query...>')
    .description('full-text search across everything')
    .option('-s, --source <id>', 'only this source')
    .option('-n, --limit <n>', 'how many', (v) => Number(v), 20)
    .option('--json', 'machine-readable')
    .action((words: string[], o) => {
      const { items, total } = store().list({ search: words.join(' '), source: o.source, limit: o.limit });
      if (o.json) return console.log(JSON.stringify({ total, items }, null, 2));
      console.log(`${total} matches`);
      for (const i of items) console.log(`${pad(i.source, 8)} ${day(i.saved_at ?? i.created_at)}  ${i.title ?? ''}${i.author ? ` (${i.author})` : ''}\n${' '.repeat(20)}${i.url ?? i.uid}`);
    });

  const imp = program.command('import').description('bring data in from elsewhere');
  imp
    .command('legacy [sources...]')
    .description('import the old *theory stores (~/.<name>theory); safe to re-run')
    .option('--verify', 'compare counts with the old store after importing')
    .action(async (ids: string[], o) => {
      const st = store();
      const targets = pick(ids).filter((s) => s.legacy);
      for (const s of targets) {
        const dir = legacyDir(s);
        if (!existsSync(dir)) {
          console.log(`${s.id}: no ${s.legacy!.project} store at ${dir}, skipped`);
          continue;
        }
        if (st.getMode(s.id) === 'native' && !ids.length) {
          console.log(`${s.id}: already synced by keepsake, skipped (name it to import anyway)`);
          continue;
        }
        const r = await runImport(s, { store: st, log: stderrLogger(s.id) });
        console.log(`${s.id}: from ${s.legacy!.project}: +${r.added} new, ${r.updated} changed, ${r.unchanged} unchanged`);
        if (o.verify && s.legacy!.counts) {
          const theirs = await s.legacy!.counts(dir);
          const ours = st.stats(s.id).kinds;
          for (const [k, n] of Object.entries(theirs)) {
            const mine = (ours[k]?.items ?? 0) + (ours[k]?.removed ?? 0);
            console.log(`  ${mine >= n ? 'ok  ' : 'DIFF'} ${pad(k, 14)} old store ${n}, keepsake ${mine}`);
            if (mine < n) process.exitCode = 1;
          }
        }
      }
    });

  program
    .command('cutover <source>')
    .description('switch a source from its old *theory tool to keepsake')
    .option('--rollback', 'hand it back to the old tool')
    .option('--no-sync', 'do not run the first native sync now')
    .action(async (id, o) => {
      const s = requireSource(id);
      const st = store();
      const log = stderrLogger(s.id);
      const lines = o.rollback ? rollback(st, s) : await cutover(st, s, { log });
      for (const l of lines) console.log(`- ${l}`);
      if (!o.rollback && o.sync) {
        const r = await runSync(s, { store: st, log, maxMinutes: loadConfig().maxMinutes });
        console.log(`- first native sync: +${r.added} new, ${r.updated} changed (${r.stopReason ?? 'complete'})`);
      }
    });

  program
    .command('serve')
    .description('the web viewer and the nightly scheduler, in one process')
    .option('-p, --port <n>', 'port', (v) => Number(v))
    .option('--host <addr>', 'interface to bind')
    .option('--no-schedule', 'viewer only')
    .action((o) => {
      const config = loadConfig();
      const st = store();
      const log = stderrLogger('serve');
      const server = serveWeb({ store: st, basePath: config.basePath, host: o.host ?? config.host, port: o.port ?? config.port });
      log.info(`keepsake ${VERSION} on http://${server.hostname}:${server.port}${config.basePath}/`);
      if (o.schedule) startScheduler(st, log);
    });

  const svc = program.command('service').description('run `keep serve` in the background at login');
  svc.command('install').action(() => {
    const r = service.install();
    console.log(`wrote ${r.path}`);
    if (r.started) console.log('started; it runs at login from now on.');
    else console.log(`could not start it from this session. Run this in a terminal on this machine:\n  ${r.manual}`);
  });
  svc.command('uninstall').action(() => console.log(`removed ${service.uninstall()}`));
  svc.command('status').action(() => console.log(service.serviceState()));

  const gh = program.command('gatehouse').description('publish the viewer through a label-routed gateway, at one hostname');
  gh.command('up')
    .option('--hostname <host>', 'public hostname, e.g. keepsake.example.com')
    .option('--allowed-users <emails>', 'comma-separated emails allowed through')
    .option('--network <name>', 'the gateway\'s Docker network', undefined)
    .option('--label-namespace <ns>', 'label namespace the gateway reads')
    .action((o) => {
      const config = loadConfig();
      const opts = gatehouse.gatehouseOptions(config, { hostname: o.hostname, allowedUsers: o.allowedUsers, network: o.network, labelNamespace: o.labelNamespace });
      (config as typeof config & { gatehouse?: object }).gatehouse = opts;
      saveConfig(config);
      const path = gatehouse.up(opts, config.port);
      console.log(`forwarder up (${path}); https://${opts.hostname} -> keep serve on port ${config.port}`);
    });
  gh.command('down').action(() => gatehouse.down());

  const dev = program.command('dev').description('for people (and agents) adding to keepsake');
  dev
    .command('scaffold <id>')
    .description('a new source directory with a test, wired into the registry')
    .addOption(new Option('--auth <strategy>', 'how it signs in').choices(['browser-cookies', 'oauth-pkce', 'token', 'none']).default('token'))
    .option('--title <title>', 'display name')
    .option('--site <url>', 'the service\'s home page')
    .action((id, o) => {
      for (const f of scaffoldSource({ id, auth: o.auth, title: o.title, site: o.site })) console.log(`wrote ${f}`);
      console.log('next: fill in sync() in index.ts and map.ts, record a cassette into fixtures/sync.json, then `bun test`.');
    });

  return program;
}
