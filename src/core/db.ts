/**
 * The one SQLite file. All SQL in keepsake goes through this module and
 * store.ts, so swapping bun:sqlite for node:sqlite (if the binary ever moves
 * to Node SEA) touches only `open()`.
 */
import { Database } from 'bun:sqlite';
import { chmodSync, existsSync } from 'node:fs';
import { dbPath, ensureHome } from './paths.ts';

export type DB = Database;

const MIGRATIONS: string[] = [
  // 1: the envelope, full-text search, edges, bookkeeping.
  `
  CREATE TABLE items (
    uid TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    native_id TEXT NOT NULL,
    title TEXT,
    text TEXT,
    url TEXT,
    author TEXT,
    image_url TEXT,
    created_at TEXT,
    saved_at TEXT,
    removed_at TEXT,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    last_seen_run INTEGER,
    origin TEXT NOT NULL CHECK (origin IN ('legacy', 'native')),
    hash TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX items_source_kind ON items (source, kind);
  CREATE INDEX items_saved ON items (source, saved_at);

  CREATE VIRTUAL TABLE items_fts USING fts5 (
    title, text, author,
    content = 'items', content_rowid = 'rowid',
    tokenize = 'porter unicode61'
  );
  CREATE TRIGGER items_ai AFTER INSERT ON items BEGIN
    INSERT INTO items_fts (rowid, title, text, author) VALUES (new.rowid, new.title, new.text, new.author);
  END;
  CREATE TRIGGER items_ad AFTER DELETE ON items BEGIN
    INSERT INTO items_fts (items_fts, rowid, title, text, author) VALUES ('delete', old.rowid, old.title, old.text, old.author);
  END;
  CREATE TRIGGER items_au AFTER UPDATE OF title, text, author ON items BEGIN
    INSERT INTO items_fts (items_fts, rowid, title, text, author) VALUES ('delete', old.rowid, old.title, old.text, old.author);
    INSERT INTO items_fts (rowid, title, text, author) VALUES (new.rowid, new.title, new.text, new.author);
  END;

  CREATE TABLE item_history (
    uid TEXT NOT NULL,
    at TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX item_history_uid ON item_history (uid);

  CREATE TABLE edges (
    source TEXT NOT NULL,
    src_uid TEXT NOT NULL,
    rel TEXT NOT NULL,
    dst_uid TEXT NOT NULL,
    pos INTEGER,
    PRIMARY KEY (src_uid, rel, dst_uid)
  );
  CREATE INDEX edges_dst ON edges (dst_uid, rel);

  CREATE TABLE sync_state (
    source TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (source, key)
  );

  CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('sync', 'import')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    stop_reason TEXT,
    added INTEGER NOT NULL DEFAULT 0,
    updated INTEGER NOT NULL DEFAULT 0,
    removed INTEGER NOT NULL DEFAULT 0,
    error TEXT
  );
  CREATE INDEX runs_source ON runs (source, started_at);

  CREATE TABLE locks (
    source TEXT PRIMARY KEY,
    holder TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE source_mode (
    source TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('off', 'legacy', 'native')),
    changed_at TEXT NOT NULL
  );

  CREATE TABLE user_state (
    uid TEXT PRIMARY KEY,
    excluded_at TEXT,
    bubble_at TEXT,
    note TEXT
  );
  `,
];

export function migrate(db: DB): void {
  const current = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    })();
  }
}

/** Open (and migrate) the archive. `path` defaults to ~/.keepsake/keepsake.db. */
export function open(path?: string): DB {
  if (!path) ensureHome();
  const file = path ?? dbPath();
  const db = new Database(file, { create: true });
  db.exec('PRAGMA journal_mode = WAL');
  // The archive is private: conversations, likes, sign-in adjacent data.
  for (const f of [file, `${file}-wal`, `${file}-shm`]) if (file !== ':memory:' && existsSync(f)) chmodSync(f, 0o600);
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

export function openReadonly(path?: string): DB {
  const db = new Database(path ?? dbPath(), { readonly: true });
  db.exec('PRAGMA busy_timeout = 10000');
  return db;
}
