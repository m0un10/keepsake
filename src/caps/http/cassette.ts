/**
 * Recorded HTTP, so a source's sync can be tested without the network or a
 * login. A cassette is JSON: request key ("GET /path?query") to the response.
 * Matching ignores the host, so the same cassette serves any base URL.
 *
 * The repo is public: `scrub` runs on everything recorded. Review cassettes
 * before committing them anyway.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { FetchFn } from './client.ts';

export interface Recorded {
  status: number;
  headers?: Record<string, string>;
  body: unknown;
}

export type Cassette = Record<string, Recorded | Recorded[]>;

export const requestKey = (url: string, method = 'GET') => `${method.toUpperCase()} ${url.replace(/^https?:\/\/[^/]+/, '')}`;

/** A fetch that answers from the cassette and fails loudly on anything unrecorded. */
export function replayFetch(cassette: Cassette): FetchFn & { unused(): string[] } {
  const served = new Map<string, number>();
  const fn = (async (input: string, init?: RequestInit) => {
    const key = requestKey(input, init?.method);
    const entry = cassette[key];
    if (!entry) throw Object.assign(new Error(`cassette has no response for ${key}`), { fatal: true });
    const n = served.get(key) ?? 0;
    served.set(key, n + 1);
    const rec = Array.isArray(entry) ? entry[Math.min(n, entry.length - 1)] : entry;
    const body = typeof rec.body === 'string' ? rec.body : JSON.stringify(rec.body);
    return new Response(body, { status: rec.status, headers: rec.headers });
  }) as FetchFn & { unused(): string[] };
  fn.unused = () => Object.keys(cassette).filter((k) => !served.has(k));
  return fn;
}

const SECRET_KEYS = /token|secret|password|session|cookie|authorization|email|phone/i;

export function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.test(k) && typeof v === 'string' ? '[scrubbed]' : scrub(v)]));
  }
  return value;
}

/** Wrap a real fetch and write every exchange to `path` on `save()`. */
export function recordingFetch(path: string, inner: FetchFn = (i, init) => fetch(i, init)): FetchFn & { save(): void } {
  const cassette: Cassette = {};
  const fn = (async (input: string, init?: RequestInit) => {
    const res = await inner(input, init);
    const text = await res.clone().text();
    let body: unknown = text;
    try {
      body = scrub(JSON.parse(text));
    } catch {}
    const key = requestKey(input, init?.method);
    const rec: Recorded = { status: res.status, body };
    const prev = cassette[key];
    cassette[key] = prev ? [...(Array.isArray(prev) ? prev : [prev]), rec] : rec;
    return res;
  }) as FetchFn & { save(): void };
  fn.save = () => writeFileSync(path, `${JSON.stringify(cassette, null, 2)}\n`);
  return fn;
}

export const loadCassette = (path: string): Cassette => JSON.parse(readFileSync(path, 'utf8'));
