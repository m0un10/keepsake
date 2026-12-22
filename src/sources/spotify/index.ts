import { oauthPkce } from '../../caps/auth/oauth-pkce.ts';
import { HttpError } from '../../caps/http/client.ts';
import { defineSource, type SyncContext } from '../../core/define.ts';
import { countJsonl, readJson, readJsonl } from '../../legacy/jsonl.ts';
import icon from './icon.svg' with { type: 'text' };
import { type Artist, artistItem, parsePlaylist, parseTrack, type Playlist, playlistItem, type Track, trackItem } from './map.ts';

/**
 * Liked Songs (incremental on the newest added_at), then playlists (skipped
 * while their snapshot_id is unchanged), then artist stubs for every artist a
 * track names, enriched where Spotify still answers.
 */
async function sync(ctx: SyncContext) {
  const warnings: string[] = [];
  let stopReason = 'complete';

  // ── Liked Songs ──────────────────────────────────────────────────────────
  const highWater = ctx.full ? null : (ctx.state.get<string>('likedHighWaterAddedAt') ?? null);
  let maxAdded = highWater;
  let contiguous = false;
  const likedSeen = new Set<string>();
  for (let offset = 0; ; ) {
    if (ctx.outOfTime()) { stopReason = 'max-minutes'; break; }
    const page = await ctx.http.json<any>(`/me/tracks?offset=${offset}&limit=50`);
    const rows: { addedAt: string | null; track: Track }[] = [];
    for (const it of page.items ?? []) {
      const t = parseTrack(it?.track);
      if (t) rows.push({ addedAt: it?.added_at ?? null, track: t });
    }
    if (rows.length === 0) { contiguous = true; break; }
    let allKnown = true;
    for (const { addedAt, track } of rows) {
      likedSeen.add(track.id);
      if (addedAt && (!maxAdded || addedAt > maxAdded)) maxAdded = addedAt;
      if (ctx.existing.get('track', track.id)?.savedAt !== addedAt) allKnown = false;
    }
    ctx.upsert(rows.map(({ addedAt, track }) => trackItem({ ...track, likedAt: addedAt })));
    offset += rows.length;
    ctx.progress(`liked songs: ${offset}/${page.total ?? '?'}`);
    if (highWater && allKnown && rows.every((r) => !r.addedAt || r.addedAt <= highWater)) { contiguous = true; stopReason = 'caught-up'; break; }
    if (offset >= (page.total ?? 0)) { contiguous = true; break; }
  }
  if (contiguous) ctx.state.set('likedHighWaterAddedAt', maxAdded);

  // Only a full pass that read every like can tell an un-like from not-yet-read.
  if (ctx.full && contiguous && stopReason === 'complete') {
    const unliked = ctx.existing.all('track').filter((e) => e.savedAt && !likedSeen.has(e.id));
    ctx.upsert(unliked.map((e) => trackItem({ ...(e.payload as Track), likedAt: null })));
    if (unliked.length) ctx.progress(`${unliked.length} tracks no longer liked`);
  }

  // ── Playlists ────────────────────────────────────────────────────────────
  const snapshots = ctx.state.get<Record<string, string>>('playlistSnapshots') ?? {};
  const playlists: Playlist[] = [];
  let enumerated = false;
  if (!ctx.outOfTime()) {
    for (let offset = 0; ; ) {
      const page = await ctx.http.json<any>(`/me/playlists?offset=${offset}&limit=50`);
      const items = (page.items ?? []).map(parsePlaylist).filter(Boolean) as Playlist[];
      if (items.length === 0) { enumerated = true; break; }
      playlists.push(...items);
      offset += items.length;
      if (offset >= (page.total ?? 0)) { enumerated = true; break; }
    }
    ctx.upsert(playlists.map(playlistItem));
  }

  let refreshed = 0;
  for (const pl of playlists) {
    if (ctx.outOfTime()) { stopReason = 'max-minutes'; break; }
    if (!ctx.full && snapshots[pl.id] === pl.snapshotId) continue;
    const members: string[] = [];
    try {
      for (let offset = 0; ; ) {
        const page = await ctx.http.json<any>(`/playlists/${pl.id}/items?offset=${offset}&limit=100`);
        const tracks = (page.items ?? []).map((e: any) => parseTrack(e?.item ?? e?.track)).filter(Boolean) as Track[];
        if (tracks.length === 0) break;
        // A playlist row carries no like; keep whatever the archive knows.
        ctx.upsert(tracks.map((t) => trackItem({ ...t, likedAt: ctx.existing.get('track', t.id)?.savedAt ?? null })));
        members.push(...tracks.map((t) => t.id));
        offset += tracks.length;
        if (offset >= (page.total ?? 0)) break;
      }
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      warnings.push(`playlist "${pl.name}": HTTP ${err.status}`);
      continue; // a half-read playlist keeps its previous membership
    }
    ctx.setEdges({ kind: 'playlist', id: pl.id }, 'contains', members.map((id) => ({ kind: 'track', id })));
    snapshots[pl.id] = pl.snapshotId;
    ctx.state.set('playlistSnapshots', snapshots);
    refreshed++;
    ctx.progress(`playlist ${refreshed}: ${pl.name} (${members.length})`);
  }
  if (ctx.full && enumerated && stopReason === 'complete') ctx.tombstoneUnseen('playlist');

  // ── Artists ──────────────────────────────────────────────────────────────
  const referenced = new Map<string, string>();
  for (const e of ctx.existing.all('track')) for (const a of (e.payload as Track).artists ?? []) referenced.set(a.id, a.name);
  const stubs = [...referenced].filter(([id]) => !ctx.existing.get('artist', id)).map(([id, name]) => artistItem({ id, name, genres: [] }));
  ctx.upsert(stubs);

  return { stopReason, warnings };
}

export default defineSource({
  id: 'spotify',
  title: 'Spotify',
  site: 'https://open.spotify.com',
  store: {
    subtitle: 'Liked songs and playlists, offline',
    category: 'Music',
    accent: '#1DB954',
    icon,
    description:
      'Saved songs, playlists and the artists behind them, read through Spotify\'s own Web API with read-only scopes ' +
      'and kept in a local archive that outlives the account.',
    highlights: ['Liked songs, playlists and artists in one archive', 'Official Web API, PKCE, read-only scopes', 'Keeps playlists the service has since removed'],
  },
  kinds: {
    track: { label: 'Tracks', card: 'track', feed: true },
    playlist: { label: 'Playlists' },
    artist: { label: 'Artists' },
  },
  auth: oauthPkce({
    authorizeUrl: 'https://accounts.spotify.com/authorize',
    tokenUrl: 'https://accounts.spotify.com/api/token',
    scopes: ['user-library-read', 'playlist-read-private', 'playlist-read-collaborative', 'user-top-read', 'user-follow-read'],
    clientIdEnv: 'SPOT_CLIENT_ID',
    appConsoleUrl: 'https://developer.spotify.com/dashboard',
    redirectPort: 5989,
  }),
  schedule: { daily: '19:10' },
  http: { baseUrl: 'https://api.spotify.com/v1', minIntervalMs: 150, maxRateLimitWaitMs: 60_000 },
  sync,

  legacy: {
    project: 'spottheory',
    dir: '.spottheory',
    dirEnv: 'SPOT_DATA_DIR',
    async import(ctx) {
      const counts = { track: 0, playlist: 0, artist: 0 };
      const members = new Map<string, string[]>();
      for await (const batch of readJsonl<Track & { playlistIds?: string[] }>(`${ctx.dir}/tracks.jsonl`)) {
        ctx.upsert(batch.map(trackItem));
        counts.track += batch.length;
        for (const t of batch) for (const p of t.playlistIds ?? []) members.set(p, [...(members.get(p) ?? []), t.id]);
      }
      for await (const batch of readJsonl<Playlist>(`${ctx.dir}/playlists.jsonl`)) {
        ctx.upsert(batch.map(playlistItem));
        counts.playlist += batch.length;
      }
      for (const [playlist, ids] of members) ctx.setEdges({ kind: 'playlist', id: playlist }, 'contains', ids.map((id) => ({ kind: 'track', id })));
      for await (const batch of readJsonl<Artist>(`${ctx.dir}/artists.jsonl`)) {
        ctx.upsert(batch.map(artistItem));
        counts.artist += batch.length;
      }
      return { counts };
    },
    async importAuth(dir) {
      const s = readJson<Record<string, unknown>>(`${dir}/session.json`);
      return s?.refreshToken ? s : null;
    },
    async importState(dir) {
      const s = readJson<{ likedHighWaterAddedAt?: string | null; playlistSnapshots?: Record<string, string> }>(`${dir}/sync-state.json`);
      return { likedHighWaterAddedAt: s?.likedHighWaterAddedAt ?? null, playlistSnapshots: s?.playlistSnapshots ?? {} };
    },
    async counts(dir) {
      return { track: await countJsonl(`${dir}/tracks.jsonl`), playlist: await countJsonl(`${dir}/playlists.jsonl`), artist: await countJsonl(`${dir}/artists.jsonl`) };
    },
  },
});

