---
'@substrat-run/model-view': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane': patch
---

A release of a listed plugin that grows what the install review shows is ranked major, so a promote within its major is refused and the admin sees the widening at the move to a new major (D-84, #3615; owner question Q5 stays open and this is its recommendation). `pluginWidening` compares the manifest fields the review is computed from (`INSTALL_REVIEW_SOURCES`, which `InstallReviewFacts` is held to by its type) rather than a list of its own, so a standing grant added to a connector, a dropped `credential: 'injected'`, a public read, a registry export or an issuer scope each count. `classify` takes the version's stored manifest beside the three artifacts (`Artifacts.manifest`); a caller that holds none ranks as before, and an app is judged when either side's model says `plugin: true`.
