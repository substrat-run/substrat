---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A staged load that has taken no part for 10 minutes, and that no move or rollback holds, may be replaced by a new load of the scope; a part, commit or discard of the replaced one is refused. A refused load names when the held one last took a part and from when it may be replaced.
