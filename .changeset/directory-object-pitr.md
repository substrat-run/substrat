---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

A directory object (the registry and each tenant's) can be restored to a point in time (D-78). Staff read an object's bookmarks and rewind it through the control plane's directory-split routes. The rewind is audited first (the new `rewindDirectoryObject` admin action), and without `force` it is held to a bookmark the object recorded within 24 hours and refused for a tenant cut over. Its answer carries the bookmark that undoes it. With the control plane's bookmark switch on, each object records a bookmark before its own schema changes; off by default.
