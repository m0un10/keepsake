/**
 * claude.ai's own web API, as the signed-in web app calls it. Parsing carried
 * over from anttheory's claude-api.ts; the transport is ctx.http.
 */
import type { HttpClient } from '../../caps/http/client.ts';
import type { Conversation, Message, Project } from './map.ts';

export interface Summary {
  id: string;
  title: string;
  updateTime: string | null;
}

const iso = (value: unknown): string | null => {
  if (typeof value === 'string') return Number.isNaN(Date.parse(value)) ? null : new Date(value).toISOString();
  if (typeof value === 'number') return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  return null;
};

export async function organizationId(http: HttpClient): Promise<string> {
  if (process.env.ANT_ORGANIZATION_ID) return process.env.ANT_ORGANIZATION_ID;
  // biome-ignore lint: the API's shape is not ours to type
  const orgs = await http.json<any[]>('/api/organizations');
  const org = orgs.find((o) => o?.capabilities?.includes?.('chat')) ?? orgs[0];
  const id = org?.uuid ?? org?.id;
  if (!id) throw new Error('No Claude organization with chat access was found for this account.');
  return String(id);
}

export async function listConversations(http: HttpClient, org: string, offset: number, limit: number): Promise<Summary[]> {
  const json = await http.json<any>(`/api/organizations/${org}/chat_conversations?limit=${limit}&offset=${offset}`);
  const rows: any[] = Array.isArray(json) ? json : (json?.items ?? json?.data ?? []);
  return rows.map((it) => ({
    id: String(it.uuid ?? it.id),
    title: it.name?.trim?.() || it.title?.trim?.() || 'Untitled',
    updateTime: iso(it.updated_at ?? it.update_time),
  }));
}

export async function fetchConversation(http: HttpClient, org: string, id: string): Promise<Conversation> {
  return parseConversation(id, await http.json(`/api/organizations/${org}/chat_conversations/${id}`));
}

export async function listProjects(http: HttpClient, org: string): Promise<Project[]> {
  const json = await http.json<any>(`/api/organizations/${org}/projects?include_harmony_projects=true`);
  const rows: any[] = Array.isArray(json) ? json : (json?.items ?? json?.projects ?? []);
  return rows.map((r) => ({ id: String(r?.uuid ?? r?.id), name: r?.name ?? 'Untitled project', createTime: iso(r?.created_at) }));
}

function textOf(value: any): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map((p) => (typeof p === 'string' ? p : (p?.text ?? p?.content ?? ''))).filter(Boolean).join('\n');
}

export function parseConversation(id: string, json: any): Conversation {
  const messages: Message[] = [];
  const media: NonNullable<Conversation['media']> = [];
  for (const [index, raw] of (json?.chat_messages ?? json?.messages ?? []).entries()) {
    const sender = raw?.sender ?? raw?.role ?? raw?.author?.role;
    const role = sender === 'human' ? 'user' : sender === 'assistant' ? 'assistant' : sender;
    if (!['user', 'assistant', 'system', 'tool'].includes(role)) continue;
    const content = raw?.content ?? raw?.text ?? raw;
    const parts: any[] = Array.isArray(content) ? content : (content?.parts ?? []);
    const pointers: string[] = [];
    for (const part of parts) {
      const url = part?.url ?? part?.file_url ?? part?.preview_url ?? part?.image_url;
      if (typeof url === 'string') pointers.push(url);
    }
    for (const a of [...(raw?.attachments ?? []), ...(raw?.files ?? [])]) {
      const url = a?.file_url ?? a?.url ?? a?.preview_url;
      if (typeof url === 'string') pointers.push(url);
    }
    const messageId = String(raw?.uuid ?? raw?.id ?? `${id}-${index}`);
    const unique = [...new Set(pointers)];
    messages.push({
      id: messageId, role, createTime: iso(raw?.created_at ?? raw?.create_time), text: textOf(content?.text ?? content),
      contentType: raw?.content?.[0]?.type ?? raw?.content_type, model: raw?.model, assetPointers: unique.length ? unique : undefined,
    });
    for (const p of unique) media.push({ pointer: p, fileId: p, messageId, kind: /image/i.test(p) ? 'image' : 'upload' });
  }
  const projectId = json?.project_uuid ?? json?.project?.uuid ?? json?.project_id;
  return {
    id: String(json?.uuid ?? json?.id ?? id),
    title: json?.name?.trim?.() || json?.title?.trim?.() || 'Untitled',
    createTime: iso(json?.created_at ?? json?.create_time),
    updateTime: iso(json?.updated_at ?? json?.update_time),
    model: json?.model,
    isArchived: Boolean(json?.is_archived ?? json?.archived_at),
    projectIds: typeof projectId === 'string' ? [projectId] : undefined,
    messages,
    media: media.length ? media : undefined,
  };
}
