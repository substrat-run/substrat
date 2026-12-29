---
"@substrat-run/control-plane-api": patch
---

A deployment that names its own hostname domain (`platformHostnameDomain`) refuses to bind a platform hostname outside it, and a fork of a scope that still has such a name is given one under its own domain.
