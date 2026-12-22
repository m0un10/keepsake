# keepsake

Keep your own copy of what you saved, liked and said on the services you use:
conversations with Claude, liked songs and playlists on Spotify, and more as
sources are added. One binary, one archive file, one web page, one nightly
job.

- **Local first.** Everything is in `~/.keepsake`, a single SQLite file with
  full-text search. Nothing is sent anywhere except back to the service it
  came from.
- **One process.** `keep serve` is the web viewer and the scheduler. Every
  source lives under one address (`/s/spotify/`, `/s/claude/`), so it can sit
  behind a single hostname.
- **Easy to install.** A self-contained binary for macOS and Linux. No
  Node, no build.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/m0un10/keepsake/main/install.sh | sh
keep init
```

`keep init` creates the archive, imports any old `*theory` stores it finds,
lets you connect sources, and offers to install `keep serve` as a login
service. Then open http://127.0.0.1:4340/.

Or run it in a container (for API-token sources, or just the viewer):

```sh
docker run -d -v keepsake:/data -p 127.0.0.1:4340:4340 ghcr.io/m0un10/keepsake
```

Sources that read a desktop browser's session (Claude) need the binary on
that desktop; they are disabled inside containers.

## Sources

| Source | Kept | Sign-in |
|---|---|---|
| Claude | conversations, projects | your browser's claude.ai session, read on every run |
| Spotify | liked songs, playlists, artists | OAuth with your own Spotify app (client id only, PKCE) |

`keep sources` lists what your build knows.

### Connecting

```sh
keep auth spotify --set clientId=<your app's client id>   # opens a browser
keep auth claude --set browser=chrome --set profile=Default
keep doctor          # checks every sign-in; exits 1 if one needs you
```

For Spotify, create an app at https://developer.spotify.com/dashboard with
redirect URI `http://127.0.0.1:5989/callback`.

## Everyday use

```sh
keep                 # status of every source
keep sync            # fetch what is new now
keep sync spotify --full   # re-read everything and record removals
keep search sourdough
keep serve           # viewer + nightly schedule (the service does this for you)
```

| Path | What |
|---|---|
| `/` | every source, with counts and when it last updated |
| `/feed` | a random handful from everything, balanced across sources |
| `/search?q=` | full-text search across everything |
| `/s/<source>/` | one source: browse by kind, search, folders and playlists |
| `/api/...` | the same as JSON |

Settings live in `~/.keepsake/config.json` (port, host, base path, Slack
webhook for alerts, per-source schedule). Environment overrides:
`KEEPSAKE_HOME`, `KEEPSAKE_PORT`, `KEEPSAKE_HOST`, `KEEPSAKE_BASE_PATH`,
`KEEPSAKE_SLACK_WEBHOOK`.

## Publishing at one hostname

`keep gatehouse up --hostname keepsake.example.com --allowed-users you@example.com`
starts a small forwarder container carrying the route labels for a
label-driven gateway (Pomerium behind a Cloudflare tunnel), pointed at
`keep serve` on the host. See [docs/hosting.md](docs/hosting.md).

## Coming from the *theory tools

keepsake runs side by side with them:

1. `keep import legacy --verify` copies each `~/.<name>theory` store in and
   checks the counts. It is safe to re-run, and the scheduler re-imports
   nightly at 19:40, after the old 19:10 job.
2. When you are ready, `keep cutover <source>` makes keepsake the one client
   for that source. It brings over the sign-in and sync position and writes a
   marker that tells the old nightly job to skip that tool.
   `keep cutover <source> --rollback` hands it back.

See [docs/legacy-cutover.md](docs/legacy-cutover.md).

## Adding a source

`keep dev scaffold <id>` in a checkout, then [docs/adding-a-source.md](docs/adding-a-source.md).
Agents: start with [AGENTS.md](AGENTS.md).

## Licence

MIT. Parts are derived from [fieldtheory-cli](https://github.com/afar1/fieldtheory-cli) (MIT); see [NOTICE](NOTICE).
