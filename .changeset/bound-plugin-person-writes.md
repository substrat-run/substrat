---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/cli": patch
"@substrat-run/contracts": patch
"@substrat-run/vertical-host": patch
---

Use the plugin's live people binding to authorize direct peer writes for a person under D-96. The router carries the write facts in the signed peer invocation body, including in signed-only mode. The local serve broker marks calls from the served people master.

Before rebuilding a dependent that relies on writes from its bound master, deploy the directory and router and complete the K-63 people-binding backfill for that dependent. Run `POST /people-bindings/backfill` as a dry run first, then apply it with `dryRun: false` while `PEOPLE_BINDING_BACKFILL=on`. Follow `nextCursor` for each pass and have tenants choose a master for any undecided installs that need direct writes.
