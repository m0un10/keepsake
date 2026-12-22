import { browserCookies } from '../../caps/auth/browser-cookies.ts';
import { defineSource } from '../../core/define.ts';
import { readJson, readJsonl, countJsonl } from '../../legacy/jsonl.ts';
import { fetchConversation, listConversations, listProjects, organizationId, type Summary } from './api.ts';
import icon from './icon.svg' with { type: 'text' };
import { type Conversation, conversationItem, type Project, projectItem } from './map.ts';

const PAGE = 100;

export default defineSource({
  id: 'claude',
  title: 'Claude',
  site: 'https://claude.ai',
  store: {
    subtitle: 'Every Claude conversation, on disk',
    category: 'Productivity',
    accent: '#D97757',
    icon,
    description:
      'Conversations with Claude are working notes: the reasoning that led somewhere, in the words you used at the time. ' +
      'keepsake keeps every one in a searchable local archive and shows it back the way it read.',
    highlights: [
      'Every conversation and message in a searchable archive',
      'Session read live from a signed-in browser; nothing stored',
      'Projects kept as folders',
    ],
  },
  kinds: {
    conversation: { label: 'Conversations', card: 'conversation', feed: true },
    project: { label: 'Projects' },
  },
  auth: browserCookies({ domain: 'claude.ai', names: ['sessionKey', 'cf_clearance'], required: ['sessionKey'], mode: 'live', signInUrl: 'https://claude.ai' }),
  hostOnly: true,
  schedule: { daily: '19:10' },
  http: { baseUrl: 'https://claude.ai', minIntervalMs: 250, maxRateLimitWaitMs: 120_000 },

  async sync(ctx) {
    const org = await organizationId(ctx.http);
    const highWater = ctx.full ? null : (ctx.state.get<string>('highWaterUpdateTime') ?? null);
    let maxSeen = highWater;

    // Enumerate newest-first; queue what is new or changed.
    const queue: Summary[] = [];
    let offset = 0;
    let stopReason = 'complete';
    let fromTop = true;
    for (;;) {
      if (ctx.outOfTime()) { stopReason = 'max-minutes'; fromTop = false; break; }
      const page = await listConversations(ctx.http, org, offset, PAGE);
      if (page.length === 0) break;
      let allKnown = true;
      for (const s of page) {
        if (s.updateTime && (!maxSeen || s.updateTime > maxSeen)) maxSeen = s.updateTime;
        const have = ctx.existing.get('conversation', s.id);
        if (ctx.full || !have || (s.updateTime && have.savedAt && s.updateTime > have.savedAt)) {
          queue.push(s);
          allKnown = false;
        }
      }
      offset += page.length;
      ctx.progress(`listed ${offset}, ${queue.length} to fetch`);
      if (highWater && allKnown && page.every((s) => !s.updateTime || s.updateTime <= highWater)) { stopReason = 'caught-up'; break; }
      if (page.length < PAGE) break;
    }

    let fetched = 0;
    for (const s of queue) {
      if (ctx.outOfTime()) { stopReason = 'max-minutes'; break; }
      try {
        ctx.upsert([conversationItem(await fetchConversation(ctx.http, org, s.id) as Conversation & Record<string, unknown>)]);
      } catch (err) {
        if ((err as Error).name === 'RateLimitedError' || (err as Error).name === 'AuthRequiredError') throw err;
        ctx.log.warn(`skipped ${s.id}: ${(err as Error).message}`);
        continue;
      }
      fetched++;
      if (fetched % 25 === 0) ctx.progress(`fetched ${fetched}/${queue.length}`);
    }

    try {
      const projects = await listProjects(ctx.http, org);
      ctx.upsert(projects.map(projectItem));
    } catch (err) {
      ctx.log.warn(`projects: ${(err as Error).message}`);
    }

    // The mark claims "everything at or below this is synced": only a pass that
    // started at the top and fetched all it queued has earned it.
    if (fromTop && fetched === queue.length && stopReason !== 'max-minutes') ctx.state.set('highWaterUpdateTime', maxSeen);
    return { stopReason };
  },

  legacy: {
    project: 'anttheory',
    dir: '.anttheory',
    dirEnv: 'ANT_DATA_DIR',
    async import(ctx) {
      let conversations = 0;
      for await (const batch of readJsonl<Conversation & Record<string, unknown>>(`${ctx.dir}/conversations.jsonl`)) {
        ctx.upsert(batch.map(conversationItem));
        conversations += batch.length;
      }
      const projects = readJson<Project[]>(`${ctx.dir}/projects.json`) ?? [];
      ctx.upsert(projects.map(projectItem));
      return { counts: { conversation: conversations, project: projects.length } };
    },
    async importState(dir) {
      const s = readJson<{ highWaterUpdateTime?: string | null }>(`${dir}/backfill-state.json`);
      return s?.highWaterUpdateTime ? { highWaterUpdateTime: s.highWaterUpdateTime } : {};
    },
    async counts(dir) {
      return { conversation: await countJsonl(`${dir}/conversations.jsonl`), project: (readJson<unknown[]>(`${dir}/projects.json`) ?? []).length };
    },
  },
});
