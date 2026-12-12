---
'@substrat-run/boundary-lint': minor
'@substrat-run/cli': patch
---

R14: an app's pages call its own API through the generated client. A hand-written `fetch`, `WebSocket` or `EventSource` to `/api…` is refused in an app that declares `substrat.client` and a warning elsewhere; a reasoned `boundary-lint-allow R14` block opts a call out (D-95). `substrat push` reports the warning and pushes.
