# Moving from the *theory tools

keepsake and the old tools run side by side. Each source is in one of three modes:

| Mode | Who syncs | What keepsake does |
|---|---|---|
| `legacy` | the old tool (theory-sync, 19:10) | re-imports the old store nightly at 19:40 |
| `native` | keepsake | syncs on its schedule; the old tool skips it |
| `off` | nobody yet | nothing |

## Import

```sh
keep import legacy --verify        # every old store found under ~
keep import legacy spotify         # one
```

Imports are upserts: re-running changes only what changed. `--verify` compares
counts with what the old store holds.

## Cutover

```sh
keep cutover spotify
```

1. A final import.
2. The old tool's sign-in is copied (for OAuth sources, the refresh token), so
   you do not sign in again.
3. Its sync position (high-water marks, playlist snapshots) is copied where it
   means the same thing.
4. `~/.keepsake/cutover/<old project>` is written. theory-sync checks for this
   file and skips that tool. **This is what stops two clients fighting over one
   session:** Spotify rotates refresh tokens, and LinkedIn signs you out when
   used from two places.
5. The mode becomes `native` and a first sync runs (`--no-sync` to skip it).

`keep cutover spotify --rollback` removes the marker and returns the source
to `legacy`. If keepsake refreshed an OAuth token in the meantime, the old
tool's copy may be dead; the rollback output says how to fix it.

## Order

Sources with nothing to fight over go first (claude reads a live browser
cookie and stores nothing). Spotify next: the token carries over. LinkedIn
last, with a strict request budget.
