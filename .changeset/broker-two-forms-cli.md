---
'@substrat-run/model-emit': minor
'@substrat-run/cli': minor
'@substrat-run/adapter-cloudflare': patch
---

- model-emit: an entry with `scopes: "new-supervised"` and the broker passes `keepObjectBrokers`.
- cli: `substrat.entry.broker: "supervised"` is accepted beside `scopes: "new-supervised"`, and the CLI refuses a pinned emitter that does not keep the broker objects.
- adapter-cloudflare: a broker object whose delivery events were ever numbered stays an object after its rows are pruned, so no number is used twice.
