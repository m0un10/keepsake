/**
 * Run `keep serve` as a per-user background service: a launchd agent on
 * macOS, a systemd user unit on Linux. Inside a container there is no service
 * to install; the container is the service.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { ensureHome, logsDir } from '../core/paths.ts';

export const LABEL = 'io.keepsake.serve';
const plistPath = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unitPath = () => join(homedir(), '.config', 'systemd', 'user', 'keepsake.service');

/** The command that starts keepsake: the binary itself, or bun + this script in a checkout. */
export function selfCommand(): string[] {
  const compiled = Bun.main.startsWith('/$bunfs') || Bun.main.startsWith('B:\\~BUN');
  return compiled ? [process.execPath] : [process.execPath, Bun.main];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function launchdPlist(args: string[]): string {
  const env = { PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: homedir(), ...(process.env.KEEPSAKE_HOME ? { KEEPSAKE_HOME: process.env.KEEPSAKE_HOME } : {}) };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${k}</key><string>${esc(v)}</string>`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${esc(join(logsDir(), 'serve.log'))}</string>
  <key>StandardErrorPath</key><string>${esc(join(logsDir(), 'serve.log'))}</string>
</dict>
</plist>
`;
}

export function systemdUnit(args: string[]): string {
  return `[Unit]
Description=keepsake: archive, viewer and nightly sync
After=network-online.target

[Service]
ExecStart=${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

export interface ServiceResult {
  path: string;
  started: boolean;
  /** When the service manager refused us (an ssh or agent session on macOS), the command the human runs. */
  manual?: string;
}

export function install(): ServiceResult {
  ensureHome();
  mkdirSync(logsDir(), { recursive: true });
  const args = [...selfCommand(), 'serve'];
  if (process.platform === 'darwin') {
    const path = plistPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, launchdPlist(args));
    const domain = `gui/${process.getuid?.()}`;
    try {
      try { execFileSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' }); } catch {}
      execFileSync('launchctl', ['bootstrap', domain, path], { stdio: 'pipe' });
      return { path, started: true };
    } catch {
      return { path, started: false, manual: `launchctl bootstrap ${domain} ${path}` };
    }
  }
  if (process.platform === 'linux') {
    const path = unitPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, systemdUnit(args));
    try {
      execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'pipe' });
      execFileSync('systemctl', ['--user', 'enable', '--now', 'keepsake.service'], { stdio: 'pipe' });
      return { path, started: true };
    } catch {
      return { path, started: false, manual: 'systemctl --user enable --now keepsake.service' };
    }
  }
  throw new Error(`No service manager support on ${process.platform}; run \`keep serve\` under your own supervisor.`);
}

export function uninstall(): string {
  if (process.platform === 'darwin') {
    try { execFileSync('launchctl', ['bootout', `gui/${process.getuid?.()}/${LABEL}`], { stdio: 'ignore' }); } catch {}
    rmSync(plistPath(), { force: true });
    return plistPath();
  }
  try { execFileSync('systemctl', ['--user', 'disable', '--now', 'keepsake.service'], { stdio: 'ignore' }); } catch {}
  rmSync(unitPath(), { force: true });
  return unitPath();
}

export function serviceState(): string {
  if (process.platform === 'darwin') {
    if (!existsSync(plistPath())) return 'not installed';
    try {
      execFileSync('launchctl', ['print', `gui/${process.getuid?.()}/${LABEL}`], { stdio: 'ignore' });
      return 'running';
    } catch {
      return 'installed, not loaded';
    }
  }
  if (!existsSync(unitPath())) return 'not installed';
  try {
    return execFileSync('systemctl', ['--user', 'is-active', 'keepsake.service'], { encoding: 'utf8' }).trim();
  } catch {
    return 'installed, inactive';
  }
}
