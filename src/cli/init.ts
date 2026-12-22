/**
 * `keep init`: the first five minutes on a new machine. Every step says what
 * it is about to do, defaults to the safe choice, and can be re-run.
 */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { loadConfig, saveConfig } from '../core/config.ts';
import { open } from '../core/db.ts';
import { stderrLogger } from '../core/log.ts';
import { configPath, home } from '../core/paths.ts';
import { SOURCES } from '../core/registry.ts';
import { authEnvFor, legacyDir, runImport } from '../core/run.ts';
import { Store } from '../core/store.ts';
import * as service from '../daemon/service.ts';

const inContainer = () => existsSync('/.dockerenv') || process.env.KEEPSAKE_CONTAINER === '1';

export async function runInit(opts: { yes?: boolean }): Promise<void> {
  const interactive = !opts.yes && process.stdin.isTTY;
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask = async (q: string, def = true): Promise<boolean> => {
    if (!rl) return def;
    const a = (await rl.question(`${q} ${def ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    return a ? a.startsWith('y') : def;
  };
  const say = (s = '') => console.log(s);

  say(`keepsake keeps its archive, settings and sign-ins in ${home()}.`);
  const store = new Store(open());
  const config = loadConfig();
  if (!existsSync(configPath())) saveConfig(config);

  // 1. The old *theory stores, if this machine has them.
  const legacy = SOURCES.filter((s) => s.legacy && existsSync(legacyDir(s)));
  if (legacy.length) {
    say(`\nFound ${legacy.length} archive(s) from the *theory tools: ${legacy.map((s) => s.legacy!.project).join(', ')}.`);
    say('Importing them leaves them untouched; the old tools keep syncing and keepsake re-imports nightly until you `keep cutover` a source.');
    if (await ask('Import them now?')) {
      for (const s of legacy) {
        const r = await runImport(s, { store, log: stderrLogger(s.id) });
        say(`  ${s.id}: ${(r.added + r.updated + r.unchanged).toLocaleString()} items from ${s.legacy!.project}`);
      }
    }
  }

  // 2. Sources to sign in to now.
  const fresh = SOURCES.filter((s) => store.getMode(s.id) === 'off' && !(inContainer() && s.hostOnly));
  if (fresh.length && interactive) {
    say('\nSources you can connect now:');
    for (const s of fresh) {
      if (!(await ask(`  ${s.title} (${s.auth.describe})?`, false))) continue;
      try {
        const r = await s.auth.login(authEnvFor(s, { config }));
        if (r.ok) {
          store.setMode(s.id, 'native');
          say(`    connected; \`keep sync ${s.id}\` fetches it now, or wait for tonight.`);
        } else say(`    not yet: ${r.reason}`);
      } catch (err) {
        say(`    not yet: ${(err as Error).message}`);
      }
    }
  } else if (fresh.length) {
    say(`\nNot connected yet: ${fresh.map((s) => s.id).join(', ')}. Connect one with \`keep auth <source>\`.`);
  }

  // 3. The background service.
  if (!inContainer() && (process.platform === 'darwin' || process.platform === 'linux')) {
    say('\n`keep serve` runs the web viewer and the nightly sync. Installed as a service, it starts at login.');
    if (service.serviceState() === 'not installed' && (await ask('Install it as a service?', interactive))) {
      const r = service.install();
      say(r.started ? `  started (${r.path})` : `  written to ${r.path}; start it from a terminal on this machine with:\n    ${r.manual}`);
    }
  }

  rl?.close();
  say(`\nDone. Open http://${config.host}:${config.port}${config.basePath}/ once the service runs, or run \`keep serve\`.`);
  say('`keep status` shows every source; `keep doctor` checks the sign-ins.');
}
