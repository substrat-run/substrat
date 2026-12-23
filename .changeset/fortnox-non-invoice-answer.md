---
'@substrat-run/connector-fortnox': patch
'@substrat-run/control-plane': patch
---

An answer from Fortnox that is not an invoice at all fails the pass and is read again, instead of setting the supplier invoice aside as unreadable.
