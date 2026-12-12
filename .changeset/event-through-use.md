---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/model-emit': minor
---

A module can take an event through a use (D-89): `events.uses: [{ use: '@acme/items@1', event: 'item-added' }]`, with its handler at `imports['@acme/items@1']['item-added']`. An event its producer stamps as that member (`offered`) runs the handler as this app, from whichever install the tenant bound, with no `peers` entry; the kill switch still holds. `PERMISSIONS.md` lists each such event. Nothing stamps an event yet.
