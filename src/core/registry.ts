import { SOURCES } from '../sources/_registry.gen.ts';
import type { SourceDef } from './define.ts';

export { SOURCES };

export function findSource(id: string): SourceDef | undefined {
  const key = id.trim().toLowerCase();
  return SOURCES.find((s) => s.id === key || s.legacy?.project === key);
}

export function requireSource(id: string): SourceDef {
  const s = findSource(id);
  if (!s) throw new Error(`No source "${id}". Known: ${SOURCES.map((x) => x.id).join(', ')}`);
  return s;
}
