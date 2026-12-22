/**
 * Read and decrypt a site's cookies from a Chromium profile, the way the
 * browser itself does, and only ever send them back to that site.
 *
 * Consolidates the two copy families of chrome-cookies.ts in the *theory
 * fleet (eight variants, 343 to 571 lines). Differences from those:
 *   - the cookie database is read with the built-in SQLite, not the sqlite3 CLI;
 *   - the snapshot copies Cookies-wal and Cookies-journal with the database,
 *     because a copy of the main file alone is a stale snapshot that reads as
 *     "not signed in";
 *   - macOS and Linux only (keepsake ships no Windows build yet).
 */
import { Database } from 'bun:sqlite';
import { execFileSync } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserDef } from './browsers.ts';

export class CookieReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CookieReadError';
  }
}

const keyCache = new Map<string, { v10: Buffer; v11: Buffer | null }>();

function macKey(browser: BrowserDef): Buffer {
  for (const entry of browser.keychainEntries) {
    try {
      const password = execFileSync('security', ['find-generic-password', '-w', '-s', entry.service, '-a', entry.account], {
        encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30_000,
      }).trim();
      if (password) return pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    } catch {
      // try the next entry
    }
  }
  throw new CookieReadError(
    `Could not read the ${browser.displayName} Safe Storage key from the macOS keychain.\n` +
      'Allow access when macOS asks (choose "Always Allow"), then retry.',
  );
}

function linuxKeys(browser: BrowserDef): { v10: Buffer; v11: Buffer | null } {
  const v10 = pbkdf2Sync('peanuts', 'saltysalt', 1, 16, 'sha1');
  for (const app of browser.linuxApps ?? ['chrome']) {
    try {
      const pw = execFileSync('secret-tool', ['lookup', 'application', app], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000 }).trim();
      if (pw) return { v10, v11: pbkdf2Sync(pw, 'saltysalt', 1, 16, 'sha1') };
    } catch {
      // secret-tool missing or no entry
    }
  }
  return { v10, v11: null };
}

function keysFor(browser: BrowserDef): { v10: Buffer; v11: Buffer | null } {
  const cached = keyCache.get(browser.id);
  if (cached) return cached;
  const os = platform();
  let keys: { v10: Buffer; v11: Buffer | null };
  if (os === 'darwin') keys = { v10: macKey(browser), v11: null };
  else if (os === 'linux') keys = linuxKeys(browser);
  else throw new CookieReadError(`Reading browser cookies is not supported on ${os}. Set the cookie by hand with \`keep auth <source> --set cookie=...\`.`);
  keyCache.set(browser.id, keys);
  return keys;
}

export function decryptCookieValue(encrypted: Uint8Array, key: Buffer, dbVersion = 0, v11Key?: Buffer | null): string {
  const buf = Buffer.from(encrypted);
  if (buf.length === 0) return '';
  const prefix = buf.subarray(0, 3).toString('latin1');
  if (prefix !== 'v10' && prefix !== 'v11') return buf.toString('utf8');
  if (prefix === 'v11' && !v11Key) {
    throw new CookieReadError('This cookie is encrypted with the GNOME keyring key, which could not be read. Install libsecret-tools.');
  }
  const decipher = createDecipheriv('aes-128-cbc', prefix === 'v11' && v11Key ? v11Key : key, Buffer.alloc(16, 0x20));
  let out = Buffer.concat([decipher.update(buf.subarray(3)), decipher.final()]);
  // Chrome's cookie DB version 24+ (Chrome ~130) prefixes the plaintext with SHA256(host_key).
  if (dbVersion >= 24 && out.length > 32) out = out.subarray(32);
  return out.toString('utf8');
}

export function cookieDbPath(userDataDir: string, profile: string): string {
  const network = join(userDataDir, profile, 'Network', 'Cookies');
  return existsSync(network) ? network : join(userDataDir, profile, 'Cookies');
}

interface RawCookie {
  name: string;
  host_key: string;
  value: string;
  encrypted_value: Uint8Array;
}

/** Copy the live DB with its journal files and read the copy, so the browser can stay open. */
function readCookieRows(dbPath: string, domain: string, names: string[]): { rows: RawCookie[]; version: number } {
  if (!existsSync(dbPath)) {
    throw new CookieReadError(`No cookie database at ${dbPath}. Open the browser once, or pick another profile with \`keep auth <source> --set profile=...\`.`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'keepsake-cookies-'));
  const copy = join(dir, `${randomUUID()}.db`);
  try {
    copyFileSync(dbPath, copy);
    for (const suffix of ['-wal', '-journal', '-shm']) {
      if (existsSync(dbPath + suffix)) copyFileSync(dbPath + suffix, copy + suffix);
    }
    const db = new Database(copy);
    try {
      const version = Number((db.query("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | null)?.value ?? 0);
      const placeholders = names.map(() => '?').join(',');
      const rows = db
        .query<RawCookie, string[]>(`SELECT name, host_key, value, encrypted_value FROM cookies WHERE (host_key = ? OR host_key LIKE ?) AND name IN (${placeholders})`)
        .all(domain, `%.${domain}`, ...names);
      return { rows, version };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** name -> value for each named cookie set on `domain` or any of its subdomains. */
export function extractCookies(userDataDir: string, profile: string, domain: string, names: string[], browser: BrowserDef): Map<string, string> {
  const { rows, version } = readCookieRows(cookieDbPath(userDataDir, profile), domain, names);
  if (rows.length === 0) return new Map();
  const keys = keysFor(browser);
  const out = new Map<string, string>();
  for (const row of rows) {
    const raw = row.encrypted_value?.length ? decryptCookieValue(row.encrypted_value, keys.v10, version, keys.v11) : row.value;
    const value = raw.replace(/\0+$/g, '').trim();
    // Prefer the cookie set on the root domain when the same name exists on several hosts.
    if (value && (!out.has(row.name) || row.host_key === `.${domain}`)) out.set(row.name, value);
  }
  return out;
}

/** Whether a cookie exists, without touching the keychain. */
export function hasCookie(userDataDir: string, profile: string, domain: string, name: string): boolean {
  try {
    return readCookieRows(cookieDbPath(userDataDir, profile), domain, [name]).rows.length > 0;
  } catch {
    return false;
  }
}
