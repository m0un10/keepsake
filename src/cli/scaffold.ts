/**
 * `keep dev scaffold <id>`: a new source that already passes the conformance
 * suite with its placeholder cassette, so the first edit starts from green.
 * Run from a keepsake checkout.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface ScaffoldOptions {
  id: string;
  auth: 'browser-cookies' | 'oauth-pkce' | 'token' | 'none';
  title?: string;
  site?: string;
}

const AUTH: Record<ScaffoldOptions['auth'], { imp: string; expr: (o: Required<ScaffoldOptions>) => string }> = {
  'browser-cookies': {
    imp: "import { browserCookies } from '../../caps/auth/browser-cookies.ts';",
    expr: (o) => `browserCookies({ domain: '${new URL(o.site).hostname.replace(/^www\./, '')}', names: ['TODO_session_cookie'], mode: 'capture', signInUrl: '${o.site}' })`,
  },
  'oauth-pkce': {
    imp: "import { oauthPkce } from '../../caps/auth/oauth-pkce.ts';",
    expr: () => "oauthPkce({ authorizeUrl: 'TODO', tokenUrl: 'TODO', scopes: [], appConsoleUrl: 'TODO', redirectPort: 5999 })",
  },
  token: {
    imp: "import { token } from '../../caps/auth/token.ts';",
    expr: (o) => `token({ createUrl: '${o.site}' })`,
  },
  none: {
    imp: "import { noAuth } from '../../caps/auth/types.ts';",
    expr: () => 'noAuth',
  },
};

export function scaffoldSource(input: ScaffoldOptions): string[] {
  if (!/^[a-z][a-z0-9-]*$/.test(input.id)) throw new Error('A source id is lowercase letters, digits and dashes.');
  const root = process.cwd();
  if (!existsSync(join(root, 'src', 'sources'))) throw new Error('Run this from a keepsake checkout (no src/sources here).');
  const dir = join(root, 'src', 'sources', input.id);
  if (existsSync(dir)) throw new Error(`${dir} already exists.`);
  const o: Required<ScaffoldOptions> = { title: input.id[0].toUpperCase() + input.id.slice(1), site: `https://${input.id}.com`, ...input } as Required<ScaffoldOptions>;
  const auth = AUTH[o.auth];
  mkdirSync(join(dir, 'fixtures'), { recursive: true });

  const files: Record<string, string> = {
    'index.ts': `${auth.imp}
import { defineSource } from '../../core/define.ts';
import icon from './icon.svg' with { type: 'text' };
import { itemItem } from './map.ts';

export default defineSource({
  id: '${o.id}',
  title: '${o.title}',
  site: '${o.site}',
  store: {
    subtitle: 'TODO: one line on what is kept',
    category: 'TODO',
    accent: '#555555',
    icon,
    description: 'TODO: what this archive is, and why keep it.',
    highlights: ['TODO'],
  },
  kinds: {
    item: { label: 'Items', feed: true },
  },
  auth: ${auth.expr(o)},
  schedule: { daily: '19:10' },
  http: { baseUrl: '${o.site}', minIntervalMs: 250 },

  async sync(ctx) {
    // Read pages until caught up. Everything network-shaped goes through ctx.http;
    // cursors go in ctx.state; ctx.existing says what the archive already has.
    const page = await ctx.http.json<{ items: { id: string; name: string }[] }>('/api/items');
    ctx.upsert(page.items.map(itemItem));
    return { stopReason: 'complete' };
  },
});
`,
    'map.ts': `import type { ItemInput } from '../../core/define.ts';

/** Service record -> archive item. Keep it pure: the conformance tests and any legacy import share it. */
export function itemItem(raw: { id: string; name: string }): ItemInput {
  return { kind: 'item', id: raw.id, title: raw.name, payload: raw };
}
`,
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#555"/></svg>\n',
    'fixtures/sync.json': `${JSON.stringify({ 'GET /api/items': { status: 200, body: { items: [{ id: '1', name: 'First' }, { id: '2', name: 'Second' }] } } }, null, 2)}\n`,
  };
  const written: string[] = [];
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body);
    written.push(join('src', 'sources', o.id, name));
  }
  execFileSync(process.execPath, [join(root, 'scripts', 'gen-registry.ts')], { stdio: 'ignore' });
  written.push('src/sources/_registry.gen.ts');
  return written;
}
