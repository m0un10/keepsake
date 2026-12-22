/** Tiny HTML helpers: every interpolated value goes through `h` unless it is already Html. */

export class Html {
  constructor(readonly value: string) {}
  toString() {
    return this.value;
  }
}

export const raw = (s: string) => new Html(s);

export function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type Part = Html | string | number | null | undefined | false | Part[];

const render = (p: Part): string =>
  p === null || p === undefined || p === false ? '' : Array.isArray(p) ? p.map(render).join('') : p instanceof Html ? p.value : esc(p);

/** Tagged template: `h\`<b>${name}</b>\`` escapes `name`. */
export function h(strings: TemplateStringsArray, ...parts: Part[]): Html {
  let out = '';
  strings.forEach((s, i) => {
    out += s + (i < parts.length ? render(parts[i]) : '');
  });
  return new Html(out);
}

export function when(d: string | null | undefined): string {
  if (!d) return '';
  const t = Date.parse(d);
  if (Number.isNaN(t)) return d;
  return new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ago(d: string | null | undefined): string {
  if (!d) return 'never';
  const s = (Date.now() - Date.parse(d)) / 1000;
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export const clip = (s: string | null | undefined, n = 280) => {
  const t = (s ?? '').trim();
  return t.length > n ? `${t.slice(0, n).trimEnd()}…` : t;
};
