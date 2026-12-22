/**
 * One web server for every source, path-routed so it sits behind a single
 * hostname:
 *
 *   /                    the shelf: one tile per source
 *   /feed                a random handful from every source (feedtheory's job)
 *   /search?q=           full-text search across everything
 *   /s/<id>/             one source: kinds, search, paging, folders
 *   /s/<id>/item/<uid>   one item, with what it contains and what contains it
 *   /api/...             the same as JSON
 *   /healthz
 *
 * Every link carries the configured base path, so it also works under a prefix.
 */
import type { SourceDef } from '../core/define.ts';
import { SOURCES, findSource } from '../core/registry.ts';
import { allStatus, sourceStatus, type SourceStatus } from '../core/status.ts';
import type { ItemRow, Store } from '../core/store.ts';
import { VERSION } from '../version.ts';
import { card, detail, toView } from './cards.ts';
import { ago, h, type Html, raw } from './html.ts';
import { CSS } from './style.ts';

const PAGE = 40;

export interface WebOptions {
  store: Store;
  basePath: string;
}

export function handler(opts: WebOptions): (req: Request) => Promise<Response> {
  const { store } = opts;
  const base = opts.basePath;

  const page = (title: string, active: string, body: Html, q = '', status = 200) =>
    new Response(
      h`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${raw(CSS)}</style></head><body>
<header class="top"><div class="in"><a class="brand" href="${base}/">keepsake</a>
<nav><a href="${base}/" class="${active === 'shelf' ? 'on' : ''}">Shelf</a><a href="${base}/feed" class="${active === 'feed' ? 'on' : ''}">Feed</a></nav>
<form action="${base}/search"><input type="search" name="q" placeholder="Search everything" value="${q}"></form></div></header>
<main>${body}</main></body></html>`.value,
      { status, headers: { 'content-type': 'text/html; charset=utf-8' } },
    );

  const json = (data: unknown, status = 200) => Response.json(data, { status });
  const notFound = () => page('Not found', '', h`<h1>Not found</h1><p><a href="${base}/">Back to the shelf</a></p>`, '', 404);

  function tile(s: SourceDef, st: SourceStatus): Html {
    const counts = Object.entries(st.stats.kinds).map(([k, c]) => `${c.items.toLocaleString()} ${(s.kinds[k]?.label ?? k).toLowerCase()}`);
    const last = st.mode === 'legacy' ? st.lastImport?.at : st.lastSync?.at;
    const failed = (st.mode === 'native' && st.lastSync?.status === 'failed') || st.auth?.ok === false;
    return h`<a class="tile" href="${base}/s/${s.id}/" style="--accent-c:${s.store.accent}">
      <div class="row"><span class="icon">${raw(s.store.icon)}</span><div><div class="name">${s.title}</div><div class="sub">${s.store.subtitle}</div></div></div>
      <div class="facts">${counts.length ? counts.map((c) => h`<span class="chip">${c}</span>`) : h`<span class="chip">empty</span>`}</div>
      <div class="facts"><span class="chip${failed ? ' warn' : ''}">${st.mode === 'legacy' ? `from ${s.legacy?.project}` : st.mode === 'native' ? 'synced by keepsake' : 'not set up'}</span>
        <span class="chip">${st.syncing ? 'syncing now' : `updated ${ago(last)}`}</span></div></a>`;
  }

  async function shelf(): Promise<Response> {
    const statuses = await allStatus(store);
    const total = statuses.reduce((n, s) => n + s.stats.items, 0);
    return page('keepsake', 'shelf', h`<h1>Your archive</h1><p class="muted">${total.toLocaleString()} things kept from ${SOURCES.length} services, on this machine.</p>
      <div class="grid">${SOURCES.map((s, i) => tile(s, statuses[i]))}</div>`);
  }

  function sourcePage(s: SourceDef, url: URL): Response {
    const kinds = Object.keys(s.kinds);
    const kind = url.searchParams.get('kind') ?? kinds[0];
    const q = url.searchParams.get('q') ?? '';
    const inUid = url.searchParams.get('in') ?? undefined;
    const removed = url.searchParams.get('removed') === '1';
    const p = Math.max(0, Number(url.searchParams.get('p') ?? 0) || 0);
    const { items, total } = store.list({ source: s.id, kind: inUid ? undefined : kind, search: q || undefined, in: inUid, includeRemoved: removed, limit: PAGE, offset: p * PAGE });
    const stats = store.stats(s.id);
    const link = (patch: Record<string, string | number | undefined>) => {
      const u = new URLSearchParams({ kind, ...(q ? { q } : {}), ...(removed ? { removed: '1' } : {}) });
      for (const [k, v] of Object.entries(patch)) v === undefined ? u.delete(k) : u.set(k, String(v));
      return `${base}/s/${s.id}/?${u}`;
    };
    const inItem = inUid ? store.get(inUid) : null;
    return page(`${s.title} · keepsake`, '', h`
      <div class="hero"><span class="icon">${raw(s.store.icon)}</span><div><h1>${s.title}</h1><div class="muted">${s.store.subtitle}</div></div></div>
      <div class="tabs">${kinds.map((k) => h`<a href="${link({ kind: k, p: undefined, in: undefined })}" class="${k === kind && !inUid ? 'on' : ''}">${s.kinds[k].label} ${(stats.kinds[k]?.items ?? 0).toLocaleString()}</a>`)}</div>
      <form action="${base}/s/${s.id}/" style="margin:0 0 14px"><input type="hidden" name="kind" value="${kind}">
        <input type="search" name="q" value="${q}" placeholder="Search ${s.title}"></form>
      ${inItem ? h`<p class="muted">In <a href="${toView(inItem, base).href}">${inItem.title}</a> · <a href="${link({ in: undefined })}">show all</a></p>` : ''}
      <p class="muted">${total.toLocaleString()} ${q ? 'matches' : 'items'}${removed ? ', including removed' : ''} · <a href="${link({ removed: removed ? undefined : '1', p: undefined })}">${removed ? 'hide removed' : 'show removed'}</a></p>
      <div class="list">${items.map((r) => card(s, r, base))}</div>
      <div class="pager">${p > 0 ? h`<a href="${link({ p: p - 1 })}">← Newer</a>` : h`<span></span>`}${(p + 1) * PAGE < total ? h`<a href="${link({ p: p + 1 })}">Older →</a>` : ''}</div>`, q);
  }

  function itemPage(s: SourceDef, uid: string): Response {
    const row = store.get(uid);
    if (!row || row.source !== s.id) return notFound();
    return page(`${row.title ?? 'Item'} · ${s.title}`, '', detail(s, row, base, store.related(uid)));
  }

  /** List endpoints leave the payload out (a conversation can be megabytes); /api/<id>/item/<uid> has it. */
  const brief = (r: ItemRow) => {
    const { payload: _payload, text, ...rest } = toView(r, base);
    return { ...rest, text: text && text.length > 400 ? `${text.slice(0, 400)}…` : text };
  };
  const feedPairs = (): [string, string][] => SOURCES.flatMap((s) => Object.entries(s.kinds).filter(([, k]) => k.feed).map(([k]) => [s.id, k] as [string, string]));
  const cards = (rows: ItemRow[]) => rows.map((r) => { const s = findSource(r.source); return s ? card(s, r, base, true) : ''; });

  function feedPage(): Response {
    const rows = store.feed(feedPairs(), 30);
    return page('Feed · keepsake', 'feed', h`<h1>Feed</h1><p class="muted">A random handful from everything you kept. Reload for more.</p><div class="list">${cards(rows)}</div>`);
  }

  function searchPage(url: URL): Response {
    const q = url.searchParams.get('q') ?? '';
    const { items, total } = q ? store.list({ search: q, limit: 100 }) : { items: [], total: 0 };
    return page(`${q} · search`, '', h`<h1>Search</h1><p class="muted">${q ? `${total.toLocaleString()} matches for “${q}”` : 'Type in the box above.'}</p><div class="list">${cards(items)}</div>`, q);
  }

  return async (req: Request) => {
    const url = new URL(req.url);
    let path = url.pathname;
    if (base && path.startsWith(base)) path = path.slice(base.length) || '/';
    try {
      if (path === '/healthz') return new Response('ok');
      if (path === '/') return await shelf();
      if (path === '/feed') return feedPage();
      if (path === '/search') return searchPage(url);
      if (path === '/api/sources') return json({ version: VERSION, sources: await allStatus(store) });
      if (path === '/api/feed') return json(store.feed(feedPairs(), Number(url.searchParams.get('n') ?? 30)).map(brief));
      if (path === '/api/search') {
        const q = url.searchParams.get('q') ?? '';
        const r = q ? store.list({ search: q, source: url.searchParams.get('source') ?? undefined, limit: 100 }) : { items: [], total: 0 };
        return json({ total: r.total, items: r.items.map(brief) });
      }
      if (path === '/api/exclude' && req.method === 'POST') {
        const { uid } = (await req.json()) as { uid: string };
        store.setUserState(uid, { excludedAt: new Date().toISOString() });
        return json({ ok: true });
      }
      const m = path.match(/^\/(s|api)\/([a-z0-9-]+)(\/.*)?$/);
      if (m) {
        const s = findSource(m[2]);
        if (!s) return m[1] === 'api' ? json({ error: 'no such source' }, 404) : notFound();
        const rest = m[3] ?? '/';
        if (m[1] === 's') {
          if (rest === '/' || rest === '') return sourcePage(s, url);
          const im = rest.match(/^\/item\/(.+)$/);
          if (im) return itemPage(s, decodeURIComponent(im[1]));
          if (rest === '/icon.svg') return new Response(s.store.icon, { headers: { 'content-type': 'image/svg+xml' } });
          return notFound();
        }
        if (rest === '/' || rest === '/status') return json(await sourceStatus(store, s));
        if (rest === '/items') {
          const r = store.list({ source: s.id, kind: url.searchParams.get('kind') ?? undefined, search: url.searchParams.get('q') ?? undefined,
            limit: Math.min(500, Number(url.searchParams.get('limit') ?? 50)), offset: Number(url.searchParams.get('offset') ?? 0) });
          return json({ total: r.total, items: r.items.map(brief) });
        }
        const im = rest.match(/^\/item\/(.+)$/);
        if (im) {
          const row = store.get(decodeURIComponent(im[1]));
          return row && row.source === s.id ? json({ ...toView(row, base), related: store.related(row.uid) }) : json({ error: 'not found' }, 404);
        }
      }
      return notFound();
    } catch (err) {
      return new Response(`keepsake: ${(err as Error).message}`, { status: 500 });
    }
  };
}

export function serveWeb(opts: WebOptions & { host: string; port: number }) {
  return Bun.serve({ hostname: opts.host, port: opts.port, fetch: handler(opts) });
}
