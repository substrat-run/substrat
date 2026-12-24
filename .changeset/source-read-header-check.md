---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

The header check for read links to a file kept at the customer's storage (#4315), behind the switch that is off. A connector's `presign` definition gains a required `sample` hook (the new `presign-sample` role) naming one file under the bound folder. The platform signs that file with test header values, reads one byte from the customer's server under the typed-host rule of D-98 with no redirect followed, and records on the connection whether the server honours the headers. It runs when a folder is bound, when the connection is tested (shown as "Files open in a browser"), and from a read whose pass is missing, older than 7 days or for an earlier address. A browser link is issued only after a pass.

The check is recorded per host a link names, so in virtual-hosted style each bucket's server is checked apart, and the check's values are made of its nonce.
