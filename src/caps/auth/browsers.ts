/**
 * Where each Chromium-family browser keeps its profiles and which keychain
 * entry guards its cookie key. From the *theory fleet's 214-line browsers.ts
 * (the variant with profile discovery), which carried it in six copies.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

export interface KeychainEntry {
  service: string;
  account: string;
}

export interface BrowserDef {
  id: string;
  displayName: string;
  keychainEntries: KeychainEntry[];
  macPath?: string;
  linuxPath?: string;
  winPath?: string;
  /** secret-tool application names on Linux. */
  linuxApps?: string[];
}

export interface BrowserProfile {
  directory: string;
  name: string;
  account?: string;
}

const BROWSERS: BrowserDef[] = [
  {
    id: 'chrome', displayName: 'Google Chrome',
    keychainEntries: [
      { service: 'Chrome Safe Storage', account: 'Chrome' },
      { service: 'Chrome Safe Storage', account: 'Google Chrome' },
      { service: 'Google Chrome Safe Storage', account: 'Chrome' },
      { service: 'Google Chrome Safe Storage', account: 'Google Chrome' },
    ],
    macPath: 'Library/Application Support/Google/Chrome',
    linuxPath: '.config/google-chrome',
    winPath: 'AppData/Local/Google/Chrome/User Data',
    linuxApps: ['chrome'],
  },
  {
    id: 'chromium', displayName: 'Chromium',
    keychainEntries: [{ service: 'Chromium Safe Storage', account: 'Chromium' }],
    macPath: 'Library/Application Support/Chromium',
    linuxPath: '.config/chromium',
    winPath: 'AppData/Local/Chromium/User Data',
    linuxApps: ['chromium'],
  },
  {
    id: 'brave', displayName: 'Brave',
    keychainEntries: [
      { service: 'Brave Safe Storage', account: 'Brave' },
      { service: 'Brave Browser Safe Storage', account: 'Brave Browser' },
    ],
    macPath: 'Library/Application Support/BraveSoftware/Brave-Browser',
    linuxPath: '.config/BraveSoftware/Brave-Browser',
    winPath: 'AppData/Local/BraveSoftware/Brave-Browser/User Data',
    linuxApps: ['brave'],
  },
  {
    id: 'edge', displayName: 'Microsoft Edge',
    keychainEntries: [
      { service: 'Microsoft Edge Safe Storage', account: 'Microsoft Edge' },
      { service: 'Edge Safe Storage', account: 'Microsoft Edge' },
    ],
    macPath: 'Library/Application Support/Microsoft Edge',
    linuxPath: '.config/microsoft-edge',
    winPath: 'AppData/Local/Microsoft/Edge/User Data',
  },
  { id: 'helium', displayName: 'Helium', keychainEntries: [{ service: 'Helium Storage Key', account: 'Helium' }], macPath: 'Library/Application Support/net.imput.helium' },
  { id: 'comet', displayName: 'Comet', keychainEntries: [{ service: 'Comet Safe Storage', account: 'Comet' }], macPath: 'Library/Application Support/Comet' },
  { id: 'dia', displayName: 'Dia', keychainEntries: [{ service: 'Dia Safe Storage', account: 'Dia' }], macPath: 'Library/Application Support/Dia/User Data' },
];

export function getBrowser(id: string): BrowserDef {
  const found = BROWSERS.find((b) => b.id === id.trim().toLowerCase());
  if (!found) throw new Error(`Unknown browser "${id}". Supported: ${BROWSERS.map((b) => b.id).join(', ')}`);
  return found;
}

export const listBrowserIds = () => BROWSERS.map((b) => b.id);

export function browserUserDataDir(browser: BrowserDef): string | undefined {
  const os = platform();
  const rel = os === 'darwin' ? browser.macPath : os === 'linux' ? browser.linuxPath : os === 'win32' ? browser.winPath : undefined;
  return rel ? join(homedir(), rel) : undefined;
}

/** The first installed browser, or Chrome so error messages stay familiar. */
export function detectBrowser(): BrowserDef {
  for (const browser of BROWSERS) {
    const dir = browserUserDataDir(browser);
    if (dir && existsSync(dir)) return browser;
  }
  return BROWSERS[0];
}

/** Profiles from Local State (friendly names, signed-in accounts) plus any on disk it omits. */
export function listBrowserProfiles(userDataDir: string): BrowserProfile[] {
  const profiles = new Map<string, BrowserProfile>();
  const localState = join(userDataDir, 'Local State');
  if (existsSync(localState)) {
    try {
      const cache = JSON.parse(readFileSync(localState, 'utf8'))?.profile?.info_cache ?? {};
      for (const [directory, raw] of Object.entries(cache) as [string, { name?: string; user_name?: string }][]) {
        profiles.set(directory, { directory, name: raw?.name?.trim() || directory, account: raw?.user_name?.trim() || undefined });
      }
    } catch {
      // A malformed Local State should not hide profiles visible on disk.
    }
  }
  if (existsSync(userDataDir)) {
    for (const entry of readdirSync(userDataDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^(Default|Profile \d+)$/.test(entry.name)) continue;
      if (!profiles.has(entry.name) && existsSync(join(userDataDir, entry.name, 'Preferences'))) {
        profiles.set(entry.name, { directory: entry.name, name: entry.name });
      }
    }
  }
  return [...profiles.values()].sort((a, b) =>
    a.directory === 'Default' ? -1 : b.directory === 'Default' ? 1 : a.directory.localeCompare(b.directory, undefined, { numeric: true }));
}
