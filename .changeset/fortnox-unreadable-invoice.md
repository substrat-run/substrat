---
'@substrat-run/connector-fortnox': minor
'@substrat-run/control-plane': patch
---

A Fortnox supplier invoice the connector cannot read no longer stops the ones after it: it is set aside, named with its field in the failed sync, and tried again each pass until it lands.
