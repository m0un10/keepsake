/**
 * Moving one source from its old *theory tool to keepsake.
 *
 * While a source is in mode 'legacy', the old tool syncs and keepsake only
 * imports. Cutover makes keepsake the one client: a final import, the old
 * tool's credentials and cursors carried over, and a marker file that the old
 * nightly job (theory-sync) checks so it stops syncing that tool. Two clients
 * sharing one Spotify refresh token, or one LinkedIn session, break each other.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SourceDef } from './define.ts';
import type { Logger } from './log.ts';
import { home } from './paths.ts';
import { legacyDir, runImport } from './run.ts';
import { fileSecretStore, type SecretStore } from './secrets.ts';
import type { Store } from './store.ts';

export const cutoverDir = () => join(home(), 'cutover');
export const markerPath = (source: SourceDef) => join(cutoverDir(), source.legacy?.project ?? source.id);

export async function cutover(store: Store, source: SourceDef, opts: { log: Logger; secrets?: SecretStore }): Promise<string[]> {
  if (!source.legacy) throw new Error(`${source.id} has no old tool to cut over from.`);
  const secrets = opts.secrets ?? fileSecretStore();
  const dir = legacyDir(source);
  const done: string[] = [];

  const imported = await runImport(source, { store, dir, log: opts.log, secrets });
  done.push(`final import from ${dir}: +${imported.added} new, ${imported.updated} changed`);

  if (source.legacy.importAuth && !secrets.get(source.id)) {
    const auth = await source.legacy.importAuth(dir);
    if (auth) {
      secrets.set(source.id, auth);
      done.push(`carried over the ${source.legacy.project} sign-in`);
    }
  }
  if (source.legacy.importState) {
    const state = await source.legacy.importState(dir);
    for (const [k, v] of Object.entries(state)) store.setState(source.id, k, v);
    if (Object.keys(state).length) done.push(`carried over sync position (${Object.keys(state).join(', ')})`);
  }

  mkdirSync(cutoverDir(), { recursive: true });
  writeFileSync(markerPath(source), `${JSON.stringify({ source: source.id, project: source.legacy.project, at: new Date().toISOString() })}\n`);
  done.push(`wrote ${markerPath(source)}: theory-sync skips ${source.legacy.project} from now on`);

  store.setMode(source.id, 'native');
  done.push(`${source.id} now syncs from keepsake`);
  return done;
}

export function rollback(store: Store, source: SourceDef): string[] {
  rmSync(markerPath(source), { force: true });
  store.setMode(source.id, 'legacy');
  const notes = [`${source.id} is fed from ${source.legacy?.project} again; theory-sync resumes it on its next run`];
  if (source.auth.kind === 'oauth-pkce') {
    notes.push(
      `if keepsake refreshed the ${source.title} token, the old tool's copy may be dead: copy ~/.keepsake/secrets/${source.id}.json over its session.json, or sign in again with the old tool`,
    );
  }
  return notes;
}

export const isCutOver = (source: SourceDef) => existsSync(markerPath(source));
