---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/kernel': patch
'@substrat-run/control-plane': patch
---

One tenant's directory object can be restored from its export into a fresh object, under a new epoch. Staff list a tenant's exports and load one through the control plane's directory-split routes. The restore is audited first, as the new `restoreDirectoryObject` admin action, and never brings back the key of an erased person. The backfill fills a restored or rewound tenant again.
