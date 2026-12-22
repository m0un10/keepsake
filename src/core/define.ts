/**
 * The source contract. A source is one directory under src/sources/<id>/ whose
 * index.ts default-exports `defineSource({...})`. That one definition is all
 * the CLI, the scheduler, the web viewer, the storefront and the feed need:
 * nothing else lists sources anywhere.
 */
import type { AuthStrategy } from '../caps/auth/types.ts';
import type { HttpClient } from '../caps/http/client.ts';
import type { Logger } from './log.ts';

export interface KindDef {
  /** Plural, human: "Conversations", "Liked tracks". */
  label: string;
  /** Which generic card renders it when the source has no card of its own. */
  card?: CardStyle;
  /** Resurfaces in the cross-source feed (things worth being reminded of, not containers). */
  feed?: boolean;
}

export type CardStyle = 'default' | 'conversation' | 'track' | 'video' | 'post' | 'page' | 'film';

/** Storefront copy: what used to live in each project's theory-app.json. */
export interface StoreInfo {
  subtitle: string;
  category: string;
  /** #rrggbb */
  accent: string;
  /** Inline SVG, 64x64 viewBox. */
  icon: string;
  description: string;
  highlights: string[];
  whatsNew?: string[];
}

export interface Schedule {
  /** 24h local time, "19:10". */
  daily: string;
}

/** What a source writes: the one envelope every item in the archive shares. */
export interface ItemInput {
  kind: string;
  /** The service's own id. `uid` becomes `<source>:<kind>:<id>`. */
  id: string;
  title?: string;
  text?: string;
  url?: string;
  author?: string;
  imageUrl?: string;
  /** When it was made on the service (posted, released, started). ISO 8601. */
  createdAt?: string | null;
  /** When you saved, liked or last touched it. ISO 8601. */
  savedAt?: string | null;
  /** The service reported it gone (unliked, unsaved, deleted). */
  removedAt?: string | null;
  /** Everything else, verbatim enough to rebuild from. */
  payload: unknown;
}

export interface EdgeInput {
  /** The item that contains or points: a playlist, a folder, a parent page. */
  from: { kind: string; id: string };
  rel: string;
  to: { kind: string; id: string };
  pos?: number;
}

export interface Existing {
  id: string;
  savedAt: string | null;
  createdAt: string | null;
  removedAt: string | null;
  payload: unknown;
}

export interface UpsertResult {
  added: number;
  updated: number;
  unchanged: number;
}

export interface SyncContext {
  source: string;
  /** True for a full pass (`keep sync <id> --full`): tombstoning is allowed. */
  full: boolean;
  signal: AbortSignal;
  http: HttpClient;
  state: {
    get<T>(key: string): T | undefined;
    set(key: string, value: unknown): void;
  };
  upsert(items: ItemInput[]): UpsertResult;
  /** What the archive already holds, for incremental decisions (is this one new? changed?). */
  existing: {
    get(kind: string, id: string): Existing | null;
    all(kind: string): Existing[];
  };
  /** Replace every edge of `rel` leaving `from` with this set. */
  setEdges(from: { kind: string; id: string }, rel: string, to: { kind: string; id: string }[]): void;
  /** Mark items of `kind` not upserted during this run as removed. Full passes only. */
  tombstoneUnseen(kind: string): number;
  /** True once the run's deadline has passed or it was aborted. */
  outOfTime(): boolean;
  log: Logger;
  progress(line: string): void;
}

export interface SourceDef<K extends string = string> {
  /** URL and CLI id: /s/<id>/, `keep sync <id>`. Lowercase, no spaces. */
  id: string;
  /** The display name. */
  title: string;
  /** The service's home page. */
  site: string;
  store: StoreInfo;
  kinds: Record<K, KindDef>;
  auth: AuthStrategy;
  /** Default schedule once the source is native. */
  schedule?: Schedule;
  /** Needs the host's browser or keychain, so it cannot sync inside a container. */
  hostOnly?: boolean;
  /** Rate policy for ctx.http. */
  http?: { baseUrl?: string; minIntervalMs?: number; maxRateLimitWaitMs?: number };
  sync(ctx: SyncContext): Promise<SyncOutcome | void>;
  /** The old *theory store, for `keep import legacy`. Deleted after cutover. */
  legacy?: LegacyDef;
  /** Own rendering for a kind, when the generic card styles do not fit. Return trusted HTML; escape what you interpolate. */
  views?: {
    card?: Partial<Record<K, (item: ViewItem) => string>>;
    detail?: Partial<Record<K, (item: ViewItem) => string>>;
  };
}

/** An archived item as the viewer hands it to a source's own card or detail renderer. */
export interface ViewItem {
  uid: string;
  kind: string;
  id: string;
  title: string | null;
  text: string | null;
  url: string | null;
  author: string | null;
  imageUrl: string | null;
  createdAt: string | null;
  savedAt: string | null;
  removedAt: string | null;
  payload: any;
  /** Link to this item's page in the viewer. */
  href: string;
}

export interface SyncOutcome {
  /** Why the run stopped: 'complete', 'caught-up', 'rate-limited', 'max-minutes'. */
  stopReason?: string;
  warnings?: string[];
  /** When a blown quota lifts; the scheduler will not run before this. */
  rateLimitedUntil?: string;
}

export interface LegacyContext {
  /** The old store's data directory (`~/.<name>theory`). */
  dir: string;
  upsert(items: ItemInput[]): UpsertResult;
  setEdges(from: { kind: string; id: string }, rel: string, to: { kind: string; id: string }[]): void;
  log: Logger;
}

export interface LegacyDef {
  /** The old project name, e.g. 'anttheory'. */
  project: string;
  /** Default store dir, relative to home. */
  dir: string;
  /** Env var the old tool honoured for the dir. */
  dirEnv?: string;
  /** Read the old store and upsert it. Must produce the same uids as sync(). */
  import(ctx: LegacyContext): Promise<{ counts: Record<string, number> }>;
  /** Import the old tool's credentials so cutover needs no new sign-in. */
  importAuth?(dir: string): Promise<Record<string, unknown> | null>;
  /** Sync-state keys whose meaning is unchanged (cursors, high-water marks), for cutover. */
  importState?(dir: string): Promise<Record<string, unknown>>;
  /** Counts as the old tool would report them, for `keep import legacy --verify`. */
  counts?(dir: string): Promise<Record<string, number>>;
}

export function defineSource<K extends string>(def: SourceDef<K>): SourceDef<K> {
  return def;
}
