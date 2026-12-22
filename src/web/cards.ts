/**
 * Generic renderers by card style. A source picks a style per kind in its
 * definition (kinds.<kind>.card) and gets a card and a detail page for free;
 * it can override either with views.card / views.detail.
 */
import type { CardStyle, SourceDef, ViewItem } from '../core/define.ts';
import type { ItemRow } from '../core/store.ts';
import { clip, esc, h, type Html, raw, when } from './html.ts';

export function toView(row: ItemRow, base: string): ViewItem {
  return {
    uid: row.uid, kind: row.kind, id: row.native_id, title: row.title, text: row.text, url: row.url, author: row.author,
    imageUrl: row.image_url, createdAt: row.created_at, savedAt: row.saved_at, removedAt: row.removed_at,
    payload: JSON.parse(row.payload), href: `${base}/s/${row.source}/item/${encodeURIComponent(row.uid)}`,
  };
}

const styleOf = (source: SourceDef, kind: string): CardStyle => source.kinds[kind]?.card ?? 'default';

function meta(v: ViewItem, source: SourceDef, showSource: boolean): Html {
  const parts: (Html | string)[] = [];
  if (showSource) parts.push(h`<span class="src-badge"><span class="icon sm">${raw(source.store.icon)}</span>${source.title}</span>`);
  const kindLabel = source.kinds[v.kind]?.label;
  if (showSource && kindLabel) parts.push(kindLabel.replace(/s$/, ''));
  if (v.author) parts.push(v.author);
  const date = v.savedAt ?? v.createdAt;
  if (date) parts.push(when(date));
  if (v.removedAt) parts.push(h`<span class="chip warn">gone from ${source.title} ${when(v.removedAt)}</span>`);
  return h`<div class="meta">${parts.map((p, i) => h`${i ? raw('<span>·</span>') : ''}${p}`)}</div>`;
}

export function card(source: SourceDef, row: ItemRow, base: string, showSource = false): Html {
  const v = toView(row, base);
  const own = source.views?.card?.[v.kind as never] as ((i: ViewItem) => string) | undefined;
  if (own) return raw(own(v));
  const style = styleOf(source, v.kind);
  const img = v.imageUrl ? h`<img src="${v.imageUrl}" alt="" loading="lazy">` : '';
  let excerpt = v.text;
  if (style === 'conversation') {
    const first = (v.payload?.messages ?? []).find((m: { role: string; text: string }) => m.role === 'user' && m.text);
    excerpt = first?.text ?? v.text;
  }
  const count = style === 'conversation' ? `${(v.payload?.messages ?? []).length} messages` : '';
  return h`<a class="card${v.removedAt ? ' removed' : ''}" href="${v.href}">${img}<div class="body">
    <div class="title">${v.title || 'Untitled'}</div>${meta(v, source, showSource)}
    ${excerpt ? h`<div class="excerpt">${clip(excerpt, 400)}</div>` : ''}${count ? h`<div class="meta">${count}</div>` : ''}
  </div></a>`;
}

export function detail(source: SourceDef, row: ItemRow, base: string, related: { out: { rel: string; item: ItemRow }[]; in: { rel: string; item: ItemRow }[] }): Html {
  const v = toView(row, base);
  const own = source.views?.detail?.[v.kind as never] as ((i: ViewItem) => string) | undefined;
  const style = styleOf(source, v.kind);
  let body: Html;
  if (own) body = raw(own(v));
  else if (style === 'conversation') {
    body = h`${(v.payload?.messages ?? []).map((m: { role: string; text: string; createTime?: string }) =>
      h`<div class="msg ${m.role}"><div class="who">${m.role}${m.createTime ? ` · ${when(m.createTime)}` : ''}</div>${m.text}</div>`)}`;
  } else {
    body = h`<dl class="kv">${Object.entries(v.payload ?? {})
      .filter(([, val]) => val !== null && val !== undefined && val !== '' && typeof val !== 'object')
      .map(([k, val]) => h`<dt>${k}</dt><dd>${String(val)}</dd>`)}</dl>`;
  }
  const group = (title: string, rows: ItemRow[]) =>
    rows.length ? h`<h2>${title} <span class="muted">${rows.length}</span></h2><div class="list">${rows.map((r) => card(source, r, base))}</div>` : '';
  const img = v.imageUrl && style !== 'conversation' ? h`<img src="${v.imageUrl}" alt="" style="max-width:240px;border-radius:12px;display:block;margin:10px 0">` : '';
  return h`<p class="muted"><a href="${base}/s/${source.id}/?kind=${v.kind}">${source.title} · ${source.kinds[v.kind]?.label ?? v.kind}</a></p>
    <h1>${v.title || 'Untitled'}</h1>${meta(v, source, false)}
    ${v.url ? h`<p><a href="${v.url}" rel="noreferrer" target="_blank">Open on ${source.title} ↗</a></p>` : ''}
    ${img}${body}
    ${group('Contains', related.out.map((r) => r.item))}
    ${group('In', related.in.map((r) => r.item))}
    <details><summary class="muted">Raw record</summary><pre class="json">${esc(JSON.stringify(v.payload, null, 2)).length > 200_000 ? 'too large to show' : JSON.stringify(v.payload, null, 2)}</pre></details>`;
}
