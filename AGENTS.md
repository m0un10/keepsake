# AGENTS.md: how to work in keepsake

keepsake keeps a personal archive of what someone saved, liked and said on
the services they use, behind one binary, one SQLite file, one web server and
one hostname. It replaces the `*theory` fleet (anttheory, spottheory, and
siblings), which grew by copy and edit: ten copies of the same rate limiter,
eight variants of the same cookie reader, and four rosters that disagreed.
**The design exists to stop that happening again.** Read this before adding
anything.

## The one rule

A source is a directory, `src/sources/<id>/`. It contains only what is truly
about that service:

- `index.ts`: `export default defineSource({...})`: id, title, site,
  storefront copy, kinds, auth strategy, schedule, `sync(ctx)`, optional
  `legacy` import and `views`.
- `map.ts`: pure functions from the service's records to `ItemInput`.
- `api.ts` (optional): endpoint paths and response parsing.
- `icon.svg`: 64x64 viewBox.
- `fixtures/sync.json`: a recorded cassette (see below), and
  `fixtures/legacy/` if the source replaces an old `*theory` store.

**Never write HTTP, retry, rate-limit, cookie, OAuth, token, storage, locking
or scheduling code inside a source.** Those are capabilities:

| Need | Use | Lives in |
|---|---|---|
| Call the service | `ctx.http.json()` / `.text()` / `.request()` | `src/caps/http/client.ts` |
| 429s, `Retry-After`, backoff | automatic in `ctx.http` | `src/caps/http/rate-limit.ts` |
| Browser session cookies | `browserCookies({ domain, names, mode })` | `src/caps/auth/browser-cookies.ts` |
| OAuth PKCE, bring-your-own app | `oauthPkce({...})` | `src/caps/auth/oauth-pkce.ts` |
| API token | `token({ env, createUrl })` | `src/caps/auth/token.ts` |
| Remember a cursor or high-water mark | `ctx.state.get/set` | `src/core/store.ts` |
| Is this item new or changed? | `ctx.existing.get(kind, id)` | `src/core/store.ts` |
| Save items | `ctx.upsert(items)` | `src/core/store.ts` |
| Playlist, folder or parent membership | `ctx.setEdges(from, rel, to[])` | `src/core/store.ts` |
| Record removals | `ctx.tombstoneUnseen(kind)`, full passes only | `src/core/store.ts` |
| Stop on time or abort | `ctx.outOfTime()` | `src/core/run.ts` |

If the capability you need is missing, **add it to `src/caps/` with its own
tests**, then use it from the source. The next source gets it for free.

Nothing else lists sources. `scripts/gen-registry.ts` writes
`src/sources/_registry.gen.ts` from the directories, and the CLI, scheduler,
web viewer, storefront and feed all read that. Never hand-edit the generated
file; run `bun run registry`.

## Adding a source

```sh
bun src/main.ts dev scaffold <id> --auth token|browser-cookies|oauth-pkce|none --title "Name" --site https://...
bun test                      # the scaffold passes conformance as generated
```

Then fill in `sync()` and `map.ts`, replace the placeholder cassette with a
real recording, and keep `bun test` green. Full guide:
[docs/adding-a-source.md](docs/adding-a-source.md).

## The conformance suite (test/conformance.test.ts)

Every registered source must pass it. It checks that:

- the definition is complete (id, https site, `#rrggbb` accent, a 64x64 SVG icon, kinds, `HH:MM` schedule);
- a sync replayed from `fixtures/sync.json` writes only declared kinds;
- a second sync changes nothing (idempotent);
- every item renders as a card and a page;
- **for sources that replace a `*theory` store:** importing `fixtures/legacy/`
  then syncing natively adds and changes nothing. The uid and the content hash
  must agree, or cutover would duplicate the archive. Generate the legacy
  fixture with the old tool's own parser, not by hand.

## Invariants

- **uid = `<source>:<kind>:<native id>`.** Never change how a source derives
  ids; that splits the archive in two.
- `map.ts` keeps bookkeeping (`syncedAt`, fetch counters) out of `payload`, so
  the content hash only changes when the content does.
- Only a pass that read everything may advance a high-water mark or tombstone.
  A run that stopped early (time, rate limit, error) leaves both alone.
- One SQLite file, WAL, written only through `Store`. Never share it between
  the host and a container (WAL over a bind mount is not safe).
- Secrets live in `~/.keepsake/secrets/<id>.json` (0600) through `SecretStore`.
  Never log them, never put them in fixtures, never commit them.
- The repo is public: cassettes are scrubbed on record, but read them before
  committing. No personal data in fixtures.

## Commands

```sh
bun install
bun test                 # everything, including conformance
bun run typecheck
bun run registry         # after adding or removing a source directory
bun run build            # dist/keep for this machine
bun scripts/build-release.ts v0.2.0   # all four targets + SHA256SUMS
bun src/main.ts <cmd>    # run the CLI from source
```

## Releasing

Tag `vX.Y.Z` on main and push the tag. `.github/workflows/release.yml` builds
the four binaries, publishes a GitHub release with `SHA256SUMS`, and pushes
`ghcr.io/m0un10/keepsake:{vX.Y.Z,latest}`. `install.sh` installs from the latest
release.

## Writing style

Docs and comments: plain words, short sentences, no em dashes or en dashes.
Comments say why, not what.
