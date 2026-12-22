/**
 * Spotify Web API payloads -> archive items. Parsing carried over from
 * spottheory's spotify-api.ts. The spottheory import uses the same item
 * builders, so a track has one uid and one hash whichever side wrote it.
 *
 * Playlist membership is an edge (playlist -contains-> track), not a field on
 * the track, so it stays out of the track's hash.
 */
import type { ItemInput } from '../../core/define.ts';

export interface ArtistRef { id: string; name: string }

export interface Track {
  id: string;
  name: string;
  uri: string;
  artists: ArtistRef[];
  albumId?: string;
  albumName?: string;
  albumType?: string;
  releaseDate?: string;
  albumImageUrl?: string;
  durationMs: number;
  explicit: boolean;
  popularity?: number;
  trackNumber?: number;
  discNumber?: number;
  isrc?: string;
  likedAt?: string | null;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  ownerId?: string;
  ownerName?: string;
  isPublic?: boolean;
  collaborative: boolean;
  snapshotId: string;
  trackCount: number;
  imageUrl?: string;
}

export interface Artist {
  id: string;
  name: string;
  genres: string[];
  popularity?: number;
  followers?: number;
  imageUrl?: string;
  enriched?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

function pickImage(images: unknown): string | undefined {
  if (!Array.isArray(images) || images.length === 0) return undefined;
  return str([...images].sort((a, b) => (num(b?.width) ?? 0) - (num(a?.width) ?? 0))[0]?.url);
}

export function parseTrack(raw: any): Track | null {
  if (!raw || raw.type === 'episode' || raw.is_local === true) return null;
  const id = str(raw.id);
  const name = str(raw.name);
  if (!id || !name) return null;
  return {
    id, name,
    uri: str(raw.uri) ?? `spotify:track:${id}`,
    artists: Array.isArray(raw.artists) ? raw.artists.map((a: any) => ({ id: str(a?.id) ?? '', name: str(a?.name) ?? '' })).filter((a: ArtistRef) => a.id && a.name) : [],
    albumId: str(raw.album?.id),
    albumName: str(raw.album?.name),
    albumType: str(raw.album?.album_type),
    releaseDate: str(raw.album?.release_date),
    albumImageUrl: pickImage(raw.album?.images),
    durationMs: num(raw.duration_ms) ?? 0,
    explicit: raw.explicit === true,
    popularity: num(raw.popularity),
    trackNumber: num(raw.track_number),
    discNumber: num(raw.disc_number),
    isrc: str(raw.external_ids?.isrc),
    likedAt: null,
  };
}

export function parsePlaylist(raw: any): Playlist | null {
  const id = str(raw?.id);
  const name = str(raw?.name);
  const snapshotId = str(raw?.snapshot_id);
  if (!id || !name || !snapshotId) return null;
  return {
    id, name,
    description: str(raw.description),
    ownerId: str(raw.owner?.id),
    ownerName: str(raw.owner?.display_name),
    isPublic: typeof raw.public === 'boolean' ? raw.public : undefined,
    collaborative: raw.collaborative === true,
    snapshotId,
    trackCount: num(raw.items?.total) ?? num(raw.tracks?.total) ?? 0,
    imageUrl: pickImage(raw.images),
  };
}

export function parseArtist(raw: any): Artist | null {
  const id = str(raw?.id);
  const name = str(raw?.name);
  if (!id || !name) return null;
  const enriched = Array.isArray(raw.genres) || num(raw.popularity) !== undefined || num(raw.followers?.total) !== undefined;
  return {
    id, name,
    genres: Array.isArray(raw.genres) ? raw.genres.filter((g: unknown) => typeof g === 'string') : [],
    popularity: num(raw.popularity),
    followers: num(raw.followers?.total),
    imageUrl: pickImage(raw.images),
    ...(enriched ? { enriched: true } : {}),
  };
}

/** Bookkeeping the old store kept on each record; never part of the item. */
const strip = <T extends object>(r: T, keys: string[]): T => {
  const out = { ...r } as Record<string, unknown>;
  for (const k of keys) delete out[k];
  return out as T;
};

export function trackItem(raw: Track & { syncedAt?: string; playlistIds?: string[] }): ItemInput {
  const t = strip(raw, ['syncedAt', 'playlistIds']);
  return {
    kind: 'track',
    id: t.id,
    title: t.name,
    author: t.artists.map((a) => a.name).join(', '),
    text: t.albumName,
    url: `https://open.spotify.com/track/${t.id}`,
    imageUrl: t.albumImageUrl,
    createdAt: t.releaseDate ?? null,
    savedAt: t.likedAt ?? null,
    payload: t,
  };
}

export function playlistItem(raw: Playlist & { syncedAt?: string }): ItemInput {
  const p = strip(raw, ['syncedAt']);
  return {
    kind: 'playlist',
    id: p.id,
    title: p.name,
    text: p.description,
    author: p.ownerName,
    url: `https://open.spotify.com/playlist/${p.id}`,
    imageUrl: p.imageUrl,
    payload: p,
  };
}

export function artistItem(a: Artist): ItemInput {
  return {
    kind: 'artist',
    id: a.id,
    title: a.name,
    text: a.genres.join(', ') || undefined,
    url: `https://open.spotify.com/artist/${a.id}`,
    imageUrl: a.imageUrl,
    payload: a,
  };
}
