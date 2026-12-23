---
'@substrat-run/contracts': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

`platformHostnameDomain` requires `PLATFORM_HOSTNAME_DOMAIN` and throws instead of using the first base domain; a retried install names the app under it too.
