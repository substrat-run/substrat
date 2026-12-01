---
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/dashboard': patch
---

Each vertical's generated `asyncapi.json` carries every message's payload as JSON Schema, converted from the sending operation's `emits` by the new `eventPayloadSchemasOf` — the same conversion `exportedEventSchemasOf` gives `model.json` — and a message no operation declaration states says so in `x-substrat-payload`.
