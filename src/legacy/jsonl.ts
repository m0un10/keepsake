/**
 * Reading the old *theory stores. Their JSONL files can be large (the X
 * archive), so lines are streamed and handed over in batches.
 */
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

export async function* readJsonl<T>(path: string, batch = 500): AsyncGenerator<T[]> {
  if (!existsSync(path)) return;
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
  let buf: T[] = [];
  for await (const line of rl) {
    const t = line.trim();
    if (!t) continue;
    try {
      buf.push(JSON.parse(t) as T);
    } catch {
      continue; // a torn last line from an interrupted write
    }
    if (buf.length >= batch) {
      yield buf;
      buf = [];
    }
  }
  if (buf.length) yield buf;
}

export async function countJsonl(path: string): Promise<number> {
  let n = 0;
  for await (const b of readJsonl(path)) n += b.length;
  return n;
}

export function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}
