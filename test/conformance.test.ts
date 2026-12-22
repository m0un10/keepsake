/**
 * Every registered source must pass this. It is what makes "add a directory"
 * safe: a new source that breaks the contract fails here, not in production.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { noAuth } from '../src/caps/auth/types.ts';
import { loadCassette, replayFetch } from '../src/caps/http/cassette.ts';
import { SOURCES } from '../src/core/registry.ts';
import { runImport, runSync } from '../src/core/run.ts';
import { card, detail } from '../src/web/cards.ts';
import { memorySecrets, quiet, tempStore } from './helpers.ts';

const dirOf = (id: string) => join(import.meta.dir, '..', 'src', 'sources', id);

for (const source of SOURCES) {
  describe(`source: ${source.id}`, () => {
    const fixtures = join(dirOf(source.id), 'fixtures');
    const cassette = join(fixtures, 'sync.json');

    test('definition is complete', () => {
      expect(source.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(source.title.length).toBeGreaterThan(0);
      expect(source.site).toMatch(/^https:\/\//);
      expect(source.store.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(source.store.icon).toContain('<svg');
      expect(source.store.icon).toContain('viewBox="0 0 64 64"');
      expect(Object.keys(source.kinds).length).toBeGreaterThan(0);
      if (source.schedule) expect(source.schedule.daily).toMatch(/^\d\d:\d\d$/);
    });

    test('has a recorded sync to test against', () => {
      expect(existsSync(cassette)).toBe(true);
    });

    if (!existsSync(cassette)) return;

    const sync = async (store = tempStore(), full = false) => {
      const fetch = replayFetch(loadCassette(cassette));
      const r = await runSync(source, { store, fetch, auth: noAuth, secrets: memorySecrets(), log: quiet, full, ignoreMode: true });
      return { store, r, fetch };
    };

    test('sync from the cassette writes items of declared kinds only', async () => {
      const { store, r } = await sync();
      expect(r.added).toBeGreaterThan(0);
      const kinds = store.db.query<{ kind: string }, []>('SELECT DISTINCT kind FROM items').all().map((k) => k.kind);
      for (const k of kinds) expect(Object.keys(source.kinds)).toContain(k);
    });

    test('a second sync changes nothing', async () => {
      const { store } = await sync();
      const { r } = await sync(store);
      expect(r.added).toBe(0);
      expect(r.updated).toBe(0);
    });

    test('every item renders as a card and a page', async () => {
      const { store } = await sync();
      for (const row of store.list({ source: source.id, limit: 50, includeRemoved: true }).items) {
        expect(card(source, row, '').value).toContain('class="card');
        expect(detail(source, row, '', store.related(row.uid)).value).toContain('<h1>');
      }
    });

    if (source.legacy && existsSync(join(fixtures, 'legacy'))) {
      test(`importing ${source.legacy.project} and syncing natively agree (same uid, same content)`, async () => {
        const store = tempStore();
        const imported = await runImport(source, { store, dir: join(fixtures, 'legacy'), log: quiet, secrets: memorySecrets() });
        expect(imported.added).toBeGreaterThan(0);
        const { r } = await sync(store);
        // Everything the old tool stored is matched one-for-one: nothing new, nothing changed.
        expect(r.added).toBe(0);
        expect(r.updated).toBe(0);
      });
    }
  });
}
