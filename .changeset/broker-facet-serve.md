---
'@substrat-run/cli': minor
'@substrat-run/model-emit': minor
'@substrat-run/adapter-cloudflare': minor
---

A local run can serve the delivery broker through the platform's supervisor: `substrat.entry.broker: "supervised"`, off by default and only beside `substrat.entry.scopes: "supervised"`, makes the generated entry export the broker's supervisor and `substrat serve` bind it with the packaged broker. Every push path refuses the opt-in. `brokerFacetCodeFrom` also reads a broker facet published from a Text module (`BROKER_FACET_KEY`).
