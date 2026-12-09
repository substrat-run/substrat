---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

A public read follows its redirects in the platform, at most five (D-86): contracts adds `PUBLIC_READ_MAX_REDIRECTS` and `publicReadRedirect`, and a container pass's box follows each read's chain itself, judges every next hop by the public-read rule before anything is sent to it, and refuses a sixth redirect, whatever the client asked for. The supplied pass box in the platform entry is re-emitted with it.
