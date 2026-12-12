---
'@substrat-run/cli': minor
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

`substrat serve` fulfils `provision-child`: the child scope is provisioned under the dev node, kept across restarts and drained; the rules it shares with the control plane's drain move to `@substrat-run/contracts`.

A child's id is reserved for its parent and slug before the entry is asked, the child types the home type declares are judged before anything is written (`childTypeRefusal`, shared with the kernel), and a child is recorded before its request settles `done`.
