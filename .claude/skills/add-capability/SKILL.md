---
name: add-capability
description: Add a reusable capability to keepsake (an auth strategy, an HTTP helper, a parser) under src/caps/ instead of writing it inside one source. Use when a source needs something ctx does not provide.
---

1. Check src/caps/ and the table in AGENTS.md: it may already exist.
2. Put it in src/caps/<area>/<name>.ts with no import from src/sources/.
3. Auth strategies implement AuthStrategy (src/caps/auth/types.ts): login, check
   (cheap, local), headers, optional refresh. Throw AuthRequiredError with a `fix`.
4. Add tests in test/<name>.test.ts. No network in tests: use replayFetch.
5. Add a row to the capability table in AGENTS.md and to docs/adding-a-source.md.
6. Only then use it from the source that needed it.
