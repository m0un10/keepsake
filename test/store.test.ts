import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { acquire, holderOf, LockedError } from '../src/core/lock.ts';
import { canonical, ftsQuery } from '../src/core/store.ts';
import { tempStore } from './helpers.ts';

const item = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ kind: 'note', id, title, payload: { id, title, ...extra } });

describe('store', () => {
  test('upsert is idempotent and only a real change counts', () => {
    const s = tempStore();
    expect(s.upsert('src', 'native', 1, [item('1', 'a'), item('2', 'b')])).toEqual({ added: 2, updated: 0, unchanged: 0 });
    expect(s.upsert('src', 'native', 2, [item('1', 'a'), item('2', 'b')])).toEqual({ added: 0, updated: 0, unchanged: 2 });
    expect(s.upsert('src', 'native', 3, [item('1', 'a2')])).toEqual({ added: 0, updated: 1, unchanged: 0 });
    expect(s.db.query('SELECT count(*) n FROM item_history').get()).toEqual({ n: 1 });
  });

  test('hash ignores key order, so legacy and native agree', () => {
    expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
    const s = tempStore();
    s.upsert('src', 'legacy', 1, [{ kind: 'note', id: '1', payload: { x: 1, y: 2 } }]);
    expect(s.upsert('src', 'native', 2, [{ kind: 'note', id: '1', payload: { y: 2, x: 1 } }]).unchanged).toBe(1);
  });

  test('two writers never drop each other\'s rows', () => {
    const s = tempStore();
    s.upsert('src', 'native', 1, [item('1', 'from run one')]);
    s.upsert('src', 'native', 2, [item('2', 'from run two')]);
    expect(s.stats('src').items).toBe(2);
  });

  test('tombstones only what the run did not see', () => {
    const s = tempStore();
    s.upsert('src', 'native', 1, [item('1', 'a'), item('2', 'b')]);
    s.upsert('src', 'native', 2, [item('1', 'a')]);
    expect(s.tombstoneUnseen('src', 'note', 2)).toBe(1);
    expect(s.get('src:note:2')?.removed_at).toBeTruthy();
    expect(s.get('src:note:1')?.removed_at).toBeNull();
  });

  test('search is full-text with prefixes, and safe on odd input', () => {
    const s = tempStore();
    s.upsert('src', 'native', 1, [item('1', 'Sourdough starters'), item('2', 'Bike chains')]);
    expect(s.list({ search: 'sourd' }).items.map((i) => i.native_id)).toEqual(['1']);
    expect(s.list({ search: '"); DROP TABLE items; --' }).total).toBe(0);
    expect(ftsQuery('a "b"')).toBe('"a"* "b"*');
  });

  test('edges: replace membership wholesale', () => {
    const s = tempStore();
    s.upsert('src', 'native', 1, [item('p', 'list'), item('1', 'a'), item('2', 'b')]);
    s.setEdges('src', 'src:note:p', 'contains', ['src:note:1', 'src:note:2']);
    s.setEdges('src', 'src:note:p', 'contains', ['src:note:2']);
    expect(s.related('src:note:p').out.map((r) => r.item.native_id)).toEqual(['2']);
    expect(s.list({ in: 'src:note:p' }).total).toBe(1);
  });
});

describe('lease lock', () => {
  test('a second holder is refused while the first lives', () => {
    const s = tempStore();
    const lease = acquire(s.db, 'src', `${process.pid}@other-host`);
    expect(() => acquire(s.db, 'src', 'someone-else@x')).toThrow(LockedError);
    lease.release();
    acquire(s.db, 'src', 'someone-else@x').release();
  });

  test('a dead holder on this host is taken over at once', () => {
    const s = tempStore();
    const dead = spawnSync('true').pid!;
    const host = require('node:os').hostname();
    s.db.query('INSERT INTO locks (source, holder, expires_at) VALUES (?, ?, ?)').run('src', `${dead}@${host}`, Date.now() + 60_000);
    expect(holderOf(s.db, 'src')).toBeNull();
    acquire(s.db, 'src').release();
  });
});
