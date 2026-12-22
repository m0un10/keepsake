/**
 * claude.ai conversation -> archive item. Shared by the native sync and the
 * anttheory import so both produce the same uid and the same hash: a
 * conversation imported from the old store and later re-fetched natively is
 * one row, unchanged.
 */
import type { ItemInput } from '../../core/define.ts';

export interface Message {
  id: string;
  role: string;
  createTime?: string | null;
  text: string;
  contentType?: string;
  model?: string;
  assetPointers?: string[];
}

export interface Conversation {
  id: string;
  title: string;
  createTime?: string | null;
  updateTime?: string | null;
  model?: string;
  isArchived?: boolean;
  projectIds?: string[];
  messages: Message[];
  media?: { pointer: string; fileId: string; messageId?: string; kind?: string }[];
}

export interface Project {
  id: string;
  name: string;
  createTime?: string | null;
}

/** Fields that are about our bookkeeping, not the conversation, so they stay out of the hash. */
const BOOKKEEPING = ['syncedAt', 'ingestedVia', 'messageCount', 'projectNames'];

export function conversationItem(raw: Conversation & Record<string, unknown>): ItemInput {
  const payload: Record<string, unknown> = { ...raw };
  for (const k of BOOKKEEPING) delete payload[k];
  const messages = raw.messages ?? [];
  return {
    kind: 'conversation',
    id: raw.id,
    title: raw.title || 'Untitled',
    text: messages.map((m) => m.text).filter(Boolean).join('\n\n'),
    url: `https://claude.ai/chat/${raw.id}`,
    author: raw.model,
    createdAt: raw.createTime ?? null,
    savedAt: raw.updateTime ?? raw.createTime ?? null,
    payload,
  };
}

export function projectItem(p: Project): ItemInput {
  return {
    kind: 'project',
    id: p.id,
    title: p.name,
    url: `https://claude.ai/project/${p.id}`,
    createdAt: p.createTime ?? null,
    payload: p,
  };
}
