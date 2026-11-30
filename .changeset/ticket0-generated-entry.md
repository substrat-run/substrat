---
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
'@substrat-run/demo-ticket0': patch
---

ticket0 runs on a generated entry (#3524). `workerDoor` takes `services` (service accounts minted at provision, recorded in the identity directory, acted as with `door.service`), `ownerClaim`, `admitByAddress: false` and `unbind`, and hands a vertical's routes `door.caller`, `door.subject`, `door.liveReads` and `door.inviteDesk`. `renderEntry`, `pnpm lint:entry` and `substrat entry` read `substrat.entry.services` with the provision module's `SERVICE_ROLES`, and tell the host about them. `@substrat-run/adapter-cloudflare/client-context` exports `cloudflareClientContext` without loading `cloudflare:workers`. ticket0 serves the same routes as before, in the same order.
