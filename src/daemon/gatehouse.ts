/**
 * Publish `keep serve` through a label-driven reverse proxy (a "gatehouse":
 * Pomerium routes generated from Docker labels, behind a Cloudflare tunnel).
 *
 * keepsake runs on the host, where the browser and keychain are, so the
 * gateway cannot reach it as a container. This writes and starts one tiny
 * forwarder container on the gateway's network: it carries the route labels
 * and proxies to the host. One hostname for every source, because the paths
 * (/s/<id>/) do the per-source routing.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../core/config.ts';
import { home } from '../core/paths.ts';

export interface GatehouseOptions {
  hostname: string;
  allowedUsers: string;
  network: string;
  labelNamespace: string;
  image: string;
}

export function gatehouseOptions(config: Config, overrides: Partial<GatehouseOptions> = {}): GatehouseOptions {
  const g = (config as Config & { gatehouse?: Partial<GatehouseOptions> }).gatehouse ?? {};
  const pick = (k: keyof GatehouseOptions, fallback?: string) => overrides[k] ?? g[k] ?? fallback;
  const hostname = pick('hostname');
  const allowedUsers = pick('allowedUsers');
  if (!hostname || !allowedUsers) {
    throw new Error('Set the public hostname and who may sign in: `keep gatehouse up --hostname keepsake.example.com --allowed-users you@example.com`.');
  }
  return {
    hostname,
    allowedUsers,
    network: pick('network', 'gatehouse_edge')!,
    labelNamespace: pick('labelNamespace', 'recipes.platform.gatehouse')!,
    image: pick('image', 'nginx:1.27-alpine')!,
  };
}

export const composePath = () => join(home(), 'gatehouse', 'compose.yaml');

export function nginxConf(port: number): string {
  return `server {
  listen 8080;
  client_max_body_size 32m;
  location / {
    proxy_pass http://host.docker.internal:${port};
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_buffering off;
    proxy_read_timeout 300s;
  }
}
`;
}

export function composeFile(o: GatehouseOptions, port: number): string {
  const ns = o.labelNamespace;
  return `# Written by \`keep gatehouse up\`. Re-run it to change anything here.
# Forwards https://${o.hostname} (sign-in enforced by the gateway) to keep serve on the host, port ${port}.
name: keepsake-gatehouse

services:
  forwarder:
    image: ${o.image}
    container_name: keepsake-gatehouse
    restart: unless-stopped
    extra_hosts:
      - "host.docker.internal:host-gateway"
    volumes:
      - ./nginx.conf:/etc/nginx/conf.d/default.conf:ro
    labels:
      - "${ns}/enabled=true"
      - "${ns}/app-id=keepsake"
      - "${ns}/hostname=${o.hostname}"
      - "${ns}/upstream-port=8080"
      - "${ns}/upstream-scheme=http"
      - "${ns}/policy-profile=restricted"
      - "${ns}/allowed-users=${o.allowedUsers}"
      - "${ns}/pass-identity=false"
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
      interval: 30s
      timeout: 5s
      retries: 3
    networks:
      - edge

networks:
  edge:
    external: true
    name: ${o.network}
`;
}

export function up(o: GatehouseOptions, port: number): string {
  const path = composePath();
  mkdirSync(join(home(), 'gatehouse'), { recursive: true });
  writeFileSync(path, composeFile(o, port));
  writeFileSync(join(home(), 'gatehouse', 'nginx.conf'), nginxConf(port));
  execFileSync('docker', ['compose', '-f', path, 'up', '-d'], { stdio: 'inherit' });
  return path;
}

export function down(): void {
  execFileSync('docker', ['compose', '-f', composePath(), 'down'], { stdio: 'inherit' });
}
