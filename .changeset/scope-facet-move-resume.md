---
'@substrat-run/adapter-cloudflare': minor
---

A scope's move into a facet continues across wakes: a wake copies for its budget, pauses at a page boundary with the capture and the stage held open, and the next wake reads on from there (`FacetMovePaused`, `defineScopeDO`'s `facetMoveWake`).
