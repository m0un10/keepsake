/**
 * Writes and reads over the archive. Writes are row upserts keyed by uid, never
 * whole-store rewrites, so two writers cannot drop each other's rows; the lease
 * lock in lock.ts still keeps two syncs of one source apart, because their
 * cursors would fight.
 */
import { createHash } from 'node:crypto';
import type { DB } from './db.ts';
import type { Existing, ItemInput, UpsertResult } from './define.ts';

interface ExistingRow {
  native_id: string;
  saved_at: string | null;
  created_at: string | null;
  removed_at: string | null;
  payload: string;
}

const toExisting = (r: ExistingRow): Existing => ({
  id: r.native_id, savedAt: r.saved_at, createdAt: r.created_at, removedAt: r.removed_at, payload: JSON.parse(r.payload),
});

export const uidOf = (source: string, kind: string, id: string) => `${source}:${kind}:${id}`;

export type Origin = 'legacy' | 'native';
export type SourceMode = 'off' | 'legacy' | 'native';

export interface ItemRow {
  uid: string;
  source: string;
  kind: string;
  native_id: string;
  title: string | null;
  text: string | null;
  url: string | null;
  author: string | null;
  image_url: string | null;
  created_at: string | null;
  saved_at: string | null;
  removed_at: string | null;
  first_seen: string;
  last_seen: string;
  origin: Origin;
  payload: string;
}

const nowIso = () => new Date().toISOString();

/**
 * The content hash decides whether an upsert is a change. Keys are sorted, so
 * the legacy import and the native sync agree on a record whatever order each
 * built its fields in. Sync bookkeeping stays out of the payload.
 */
export function itemHash(item: ItemInput): string {
  const { kind, id, title, text, url, author, imageUrl, createdAt, savedAt, removedAt, payload } = item;
  return createHash('sha1')
    .update(canonical([kind, id, title, text, url, author, imageUrl, createdAt, savedAt, removedAt ?? null, payload]))
    .digest('hex');
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, v[k]]))
      : v);
}

export class Store {
  constructor(readonly db: DB) {}

  // ── writes ────────────────────────────────────────────────────────────────

  upsert(source: string, origin: Origin, runId: number | null, items: ItemInput[]): UpsertResult {
    const result: UpsertResult = { added: 0, updated: 0, unchanged: 0 };
    const at = nowIso();
    const get = this.db.query<{ hash: string; payload: string }, [string]>('SELECT hash, payload FROM items WHERE uid = ?');
    const insert = this.db.query(
      `INSERT INTO items (uid, source, kind, native_id, title, text, url, author, image_url, created_at, saved_at,
         removed_at, first_seen, last_seen, last_seen_run, origin, hash, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const update = this.db.query(
      `UPDATE items SET title = ?, text = ?, url = ?, author = ?, image_url = ?, created_at = ?, saved_at = ?,
         removed_at = ?, last_seen = ?, last_seen_run = ?, origin = ?, hash = ?, payload = ? WHERE uid = ?`,
    );
    const touch = this.db.query('UPDATE items SET last_seen = ?, last_seen_run = ? WHERE uid = ?');
    const history = this.db.query('INSERT INTO item_history (uid, at, payload) VALUES (?, ?, ?)');

    this.db.transaction(() => {
      for (const item of items) {
        const uid = uidOf(source, item.kind, item.id);
        const hash = itemHash(item);
        const payload = JSON.stringify(item.payload ?? null);
        const existing = get.get(uid);
        if (!existing) {
          insert.run(uid, source, item.kind, item.id, item.title ?? null, item.text ?? null, item.url ?? null,
            item.author ?? null, item.imageUrl ?? null, item.createdAt ?? null, item.savedAt ?? null,
            item.removedAt ?? null, at, at, runId, origin, hash, payload);
          result.added++;
        } else if (existing.hash !== hash) {
          history.run(uid, at, existing.payload);
          update.run(item.title ?? null, item.text ?? null, item.url ?? null, item.author ?? null,
            item.imageUrl ?? null, item.createdAt ?? null, item.savedAt ?? null, item.removedAt ?? null,
            at, runId, origin, hash, payload, uid);
          result.updated++;
        } else {
          touch.run(at, runId, uid);
          result.unchanged++;
        }
      }
    })();
    return result;
  }

  setEdges(source: string, fromUid: string, rel: string, toUids: string[]): void {
    this.db.transaction(() => {
      this.db.query('DELETE FROM edges WHERE src_uid = ? AND rel = ?').run(fromUid, rel);
      const ins = this.db.query('INSERT OR IGNORE INTO edges (source, src_uid, rel, dst_uid, pos) VALUES (?, ?, ?, ?, ?)');
      toUids.forEach((to, pos) => ins.run(source, fromUid, rel, to, pos));
    })();
  }

  tombstoneUnseen(source: string, kind: string, runId: number): number {
    return this.db
      .query(`UPDATE items SET removed_at = ? WHERE source = ? AND kind = ? AND removed_at IS NULL
              AND (last_seen_run IS NULL OR last_seen_run != ?)`)
      .run(nowIso(), source, kind, runId).changes;
  }

  existing(source: string, kind: string, id: string): Existing | null {
    const row = this.db.query<ExistingRow, [string]>('SELECT native_id, saved_at, created_at, removed_at, payload FROM items WHERE uid = ?')
      .get(uidOf(source, kind, id));
    return row ? toExisting(row) : null;
  }

  allExisting(source: string, kind: string): Existing[] {
    return this.db.query<ExistingRow, [string, string]>('SELECT native_id, saved_at, created_at, removed_at, payload FROM items WHERE source = ? AND kind = ?')
      .all(source, kind).map(toExisting);
  }

  // ── per-source state ──────────────────────────────────────────────────────

  getState<T>(source: string, key: string): T | undefined {
    const row = this.db.query<{ value: string }, [string, string]>('SELECT value FROM sync_state WHERE source = ? AND key = ?').get(source, key);
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  setState(source: string, key: string, value: unknown): void {
    this.db.query('INSERT INTO sync_state (source, key, value) VALUES (?, ?, ?) ON CONFLICT (source, key) DO UPDATE SET value = excluded.value')
      .run(source, key, JSON.stringify(value));
  }

  getMode(source: string): SourceMode {
    const row = this.db.query<{ mode: SourceMode }, [string]>('SELECT mode FROM source_mode WHERE source = ?').get(source);
    return row?.mode ?? 'off';
  }

  setMode(source: string, mode: SourceMode): void {
    this.db.query('INSERT INTO source_mode (source, mode, changed_at) VALUES (?, ?, ?) ON CONFLICT (source) DO UPDATE SET mode = excluded.mode, changed_at = excluded.changed_at')
      .run(source, mode, nowIso());
  }

  // ── runs ──────────────────────────────────────────────────────────────────

  startRun(source: string, kind: 'sync' | 'import'): number {
    return Number(this.db.query('INSERT INTO runs (source, kind, started_at) VALUES (?, ?, ?)').run(source, kind, nowIso()).lastInsertRowid);
  }

  finishRun(id: number, r: { status: 'ok' | 'failed'; stopReason?: string; added?: number; updated?: number; removed?: number; error?: string }): void {
    this.db.query('UPDATE runs SET finished_at = ?, status = ?, stop_reason = ?, added = ?, updated = ?, removed = ?, error = ? WHERE id = ?')
      .run(nowIso(), r.status, r.stopReason ?? null, r.added ?? 0, r.updated ?? 0, r.removed ?? 0, r.error ?? null, id);
  }

  lastRun(source: string, kind?: 'sync' | 'import'): RunRow | null {
    return kind
      ? this.db.query<RunRow, [string, string]>('SELECT * FROM runs WHERE source = ? AND kind = ? ORDER BY id DESC LIMIT 1').get(source, kind)
      : this.db.query<RunRow, [string]>('SELECT * FROM runs WHERE source = ? ORDER BY id DESC LIMIT 1').get(source);
  }

  // ── reads ─────────────────────────────────────────────────────────────────

  get(uid: string): ItemRow | null {
    return this.db.query<ItemRow, [string]>('SELECT * FROM items WHERE uid = ?').get(uid);
  }

  list(q: ListQuery): { items: ItemRow[]; total: number } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.source) { where.push('i.source = ?'); args.push(q.source); }
    if (q.kind) { where.push('i.kind = ?'); args.push(q.kind); }
    if (!q.includeRemoved) where.push('i.removed_at IS NULL');
    if (q.in) { where.push('i.uid IN (SELECT dst_uid FROM edges WHERE src_uid = ?)'); args.push(q.in); }
    let from = 'items i';
    if (q.search) {
      from = 'items_fts f JOIN items i ON i.rowid = f.rowid';
      where.push('items_fts MATCH ?');
      args.push(ftsQuery(q.search));
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const order = q.search ? 'ORDER BY rank' : q.random ? 'ORDER BY random()' : 'ORDER BY coalesce(i.saved_at, i.created_at, i.first_seen) DESC';
    const total = (this.db.query(`SELECT count(*) n FROM ${from} ${clause}`).get(...args) as { n: number }).n;
    const items = this.db.query<ItemRow, (string | number)[]>(`SELECT i.* FROM ${from} ${clause} ${order} LIMIT ? OFFSET ?`)
      .all(...args, q.limit ?? 50, q.offset ?? 0);
    return { items, total };
  }

  /**
   * A random handful for the feed, balanced so a big archive (14k tracks) does
   * not drown a small one (500 conversations): an even share per feed kind,
   * then shuffled. Nothing removed or hidden.
   */
  feed(pairs: [string, string][], limit = 30): ItemRow[] {
    if (!pairs.length) return [];
    const share = Math.max(1, Math.ceil(Math.min(Math.max(1, limit), 200) / pairs.length));
    const q = this.db.query<ItemRow, [string, string, number]>(
      `SELECT i.* FROM items i LEFT JOIN user_state u ON u.uid = i.uid
       WHERE i.source = ? AND i.kind = ? AND i.removed_at IS NULL AND u.excluded_at IS NULL
       ORDER BY random() LIMIT ?`);
    const rows = pairs.flatMap(([source, kind]) => q.all(source, kind, share));
    for (let i = rows.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rows[i], rows[j]] = [rows[j], rows[i]];
    }
    return rows.slice(0, limit);
  }

  /** Items this one points at (a playlist's tracks) or is pointed at by (a track's playlists). */
  related(uid: string): { out: { rel: string; item: ItemRow }[]; in: { rel: string; item: ItemRow }[] } {
    const out = this.db.query<ItemRow & { rel: string }, [string]>(
      'SELECT e.rel, i.* FROM edges e JOIN items i ON i.uid = e.dst_uid WHERE e.src_uid = ? ORDER BY e.pos LIMIT 500').all(uid);
    const inn = this.db.query<ItemRow & { rel: string }, [string]>(
      'SELECT e.rel, i.* FROM edges e JOIN items i ON i.uid = e.src_uid WHERE e.dst_uid = ? LIMIT 200').all(uid);
    return { out: out.map((r) => ({ rel: r.rel, item: r })), in: inn.map((r) => ({ rel: r.rel, item: r })) };
  }

  stats(source: string): SourceStats {
    const kinds = this.db.query<{ kind: string; n: number; removed: number }, [string]>(
      `SELECT kind, sum(removed_at IS NULL) n, sum(removed_at IS NOT NULL) removed FROM items WHERE source = ? GROUP BY kind`).all(source);
    const range = this.db.query<{ oldest: string | null; newest: string | null }, [string]>(
      `SELECT coalesce(min(saved_at), min(created_at)) oldest, coalesce(max(saved_at), max(created_at)) newest
       FROM items WHERE source = ? AND removed_at IS NULL`).get(source);
    const origins = this.db.query<{ origin: Origin; n: number }, [string]>(
      'SELECT origin, count(*) n FROM items WHERE source = ? GROUP BY origin').all(source);
    return {
      kinds: Object.fromEntries(kinds.map((k) => [k.kind, { items: k.n, removed: k.removed }])),
      items: kinds.reduce((sum, k) => sum + k.n, 0),
      oldest: range?.oldest ?? null,
      newest: range?.newest ?? null,
      origins: Object.fromEntries(origins.map((o) => [o.origin, o.n])),
    };
  }

  // ── viewer-owned state (feed exclusions and reminders) ────────────────────

  setUserState(uid: string, patch: { excludedAt?: string | null; bubbleAt?: string | null }): void {
    this.db.query(`INSERT INTO user_state (uid, excluded_at, bubble_at) VALUES (?, ?, ?)
      ON CONFLICT (uid) DO UPDATE SET excluded_at = coalesce(excluded.excluded_at, user_state.excluded_at),
                                      bubble_at = coalesce(excluded.bubble_at, user_state.bubble_at)`)
      .run(uid, patch.excludedAt ?? null, patch.bubbleAt ?? null);
  }
}

export interface ListQuery {
  source?: string;
  kind?: string;
  search?: string;
  /** Only items an edge from this uid points at. */
  in?: string;
  includeRemoved?: boolean;
  random?: boolean;
  limit?: number;
  offset?: number;
}

export interface RunRow {
  id: number;
  source: string;
  kind: 'sync' | 'import';
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'ok' | 'failed';
  stop_reason: string | null;
  added: number;
  updated: number;
  removed: number;
  error: string | null;
}

export interface SourceStats {
  kinds: Record<string, { items: number; removed: number }>;
  items: number;
  oldest: string | null;
  newest: string | null;
  origins: Partial<Record<Origin, number>>;
}

/** Turn free text into a safe FTS5 query: every word a prefix term, quotes stripped. */
export function ftsQuery(text: string): string {
  const words = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return words.length ? words.map((w) => `"${w}"*`).join(' ') : '""';
}
