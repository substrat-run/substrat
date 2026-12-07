---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
'@substrat-run/router': patch
'@substrat-run/control-plane': patch
---

A named environment can be paired with an environment of another name of a target app (D-83, #3530). A person pairs it per target app with `substrat environment pair <name> <app> <env>` (`PUT /verticals/:slug/environments/:name/peer-pairs/:target`, `DELETE` to pair it by name again; `HostAdmin.setEnvironmentPeerPair`, audited), and every peer resolution then reaches that environment in place of the one of its own name. It is never production at either end and never falls back to the same-named environment. Off by default: a pairing can be made only on a control plane with `ENVIRONMENT_PAIRED_PEER_CALLS` set to `on` (`environmentPeerPairs`), and taking one away is never refused. New in contracts: `setEnvironmentPeerPairBody`, `PEER_PAIRS_PER_ENVIRONMENT_MAX`, and `peerPairs` on an environment; in the kernel: `setEnvironmentPeerPairIn`, `environmentPeerPairIn`, `APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`.
