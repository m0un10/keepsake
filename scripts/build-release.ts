#!/usr/bin/env bun
/**
 * Cross-compile `keep` for every release target from one machine, stamp the
 * version, and write SHA256SUMS (install.sh verifies against it).
 *
 * Usage: bun scripts/build-release.ts [version]   (default: package.json version)
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const version = (process.argv[2] ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).replace(/^v/, '');
const targets = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'];
const out = join(root, 'dist', 'release');
mkdirSync(out, { recursive: true });

const versionFile = join(root, 'src', 'version.ts');
const original = readFileSync(versionFile, 'utf8');
writeFileSync(versionFile, `// Replaced at release build time from the git tag.\nexport const VERSION = '${version}';\n`);
const sums: string[] = [];
try {
  for (const t of targets) {
    const file = join(out, `keep-${t}`);
    const r = Bun.spawnSync(['bun', 'build', '--compile', '--minify', `--target=bun-${t}`, join(root, 'src', 'main.ts'), '--outfile', file], { stdout: 'inherit', stderr: 'inherit' });
    if (r.exitCode !== 0) throw new Error(`build failed for ${t}`);
    sums.push(`${createHash('sha256').update(readFileSync(file)).digest('hex')}  keep-${t}`);
  }
} finally {
  writeFileSync(versionFile, original);
}
writeFileSync(join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);
console.log(`built ${targets.length} binaries for ${version} in dist/release`);
