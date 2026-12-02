---
'@substrat-run/adapter-cloudflare': patch
---

The broker Durable Object sends its exact counts to `SUBSTRAT_BROKER_LAKE` in the directory stream's shape (snake_case fields, epoch-ms times, `row` as an object, `bytes`), so a stream bound there accepts them; it sent them camelCase with ISO times before (#3472).
