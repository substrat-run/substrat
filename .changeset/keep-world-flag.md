---
'@substrat-run/cli': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/contracts': minor
---

`substrat preview create --keep-world` keeps a seeded preview's world as it stands when its build never recorded its end, and builds nothing. keepWorld keeps only what a build left: with no build left open the push is refused and nothing is seated, built or changed (a preview never seeded is not seeded by it), a fresh preview is built as any is, and a build left open with nobody seated is built under a key of its own. A deployment from before keepWorld, read only by its unknown-field refusal, is answered with the vertical-host release that takes it.
