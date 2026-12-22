# Hosting

## On a desktop (macOS, Linux)

```sh
keep service install     # launchd agent or systemd user unit running `keep serve`
keep service status
```

Logs: `~/.keepsake/logs/serve.log`. `keep serve` binds 127.0.0.1:4340 by default.

On macOS, `launchctl bootstrap` only works from a GUI login session. From ssh
or an agent session, `keep service install` writes the plist and prints the
one command to run in a terminal on the machine.

## One hostname, behind a gateway

`keep gatehouse up` writes `~/.keepsake/gatehouse/compose.yaml` and starts
`keepsake-gatehouse`: an nginx forwarder on the gateway's Docker network,
proxying to `keep serve` on the host through `host.docker.internal`. Its
labels ask the gateway (a Pomerium controller that reads
`recipes.platform.gatehouse/*` labels) for one restricted route:

```sh
keep gatehouse up --hostname keepsake.example.com --allowed-users you@example.com \
  [--network gatehouse_edge] [--label-namespace recipes.platform.gatehouse]
```

Every source is a path under that hostname, so adding a source never needs a
new DNS record, certificate or route.

## In a container

`ghcr.io/m0un10/keepsake` runs `keep serve` on 0.0.0.0:4340 with the archive
in `/data`. Sources that read a desktop browser's cookies are not available
in a container; API-token and OAuth sources are. Sign in with
`docker exec -it <container> keep auth <source>`. Do not point a container at
a host's `~/.keepsake`: SQLite's WAL is not safe across a bind mount.
