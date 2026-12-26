---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
---

A version records which platform packages it was built with (`kernel`, `adapter-cloudflare`, `vertical-host`, `contracts`), as resolved at push and beside the version's origin. `substrat push` sends the installed versions, the platform's own build sends what it resolved in its workspace, and the control plane reads the list as data: names from a fixed list, a version's shape, anything else read as absent. A version that recorded none reads `unknown`. Older clients keep working.
