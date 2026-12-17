---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/cli": patch
"@substrat-run/contracts": patch
"@substrat-run/vertical-host": patch
---

Authorize direct peer writes for a person under D-96 using the plugin's people binding in the K-72 read model. Person calls read only KV and a separate 10-second isolate cache. A rebind takes effect after KV propagation and at most another 10 seconds of isolate caching. The publisher seeds routes for peer delegations and marked people bindings. A missing KV route answers unavailable for 10 seconds per isolate and peer key, with one background publication request per window. The router carries the write facts in the signed peer invocation body, including in signed-only mode. The local serve broker marks calls from the served people master.

Deploy the publisher and complete the K-63 people-binding backfill before deploying the router's KV-only person path. Verify that the routes and write facts are published before rebuilding a dependent that relies on them. Run `POST /people-bindings/backfill` as a dry run first, then apply it with `dryRun: false` while `PEOPLE_BINDING_BACKFILL=on`. Follow `nextCursor` for each pass and have tenants choose a master for any undecided installs that need direct writes.
