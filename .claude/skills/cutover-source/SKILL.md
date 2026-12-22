---
name: cutover-source
description: Move one source on a machine from its old *theory tool to keepsake (keep cutover), or roll it back. Use when asked to "cut over <source>", "switch <source> to keepsake", or "stop theory-sync for <source>".
---

1. `keep status`: the source must be in mode legacy with a recent import.
2. `keep import legacy <id> --verify`: counts must match.
3. Make sure the old tool is not mid-sync (ps for its bin, and the theory-sync job).
4. `keep cutover <id>`, then read every line it prints.
5. `keep status` should show it fed by keepsake. Check that the next theory-sync log
   says it skipped the old tool (the ~/.keepsake/cutover/<project> marker).
6. If anything is wrong: `keep cutover <id> --rollback`, and follow its note
   about OAuth tokens.
