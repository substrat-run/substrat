---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
---

The routes dispatcher judges a request path in one normal form, the one the router matches: escapes decoded, empty and dot segments collapsed, in any letter case. A path whose escapes do not decode is the platform's.
