---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/vertical-auth': minor
---

K-67: a preview's sign-in record follows the version it serves, so an older push's delivery records nothing (#4134), and a subject erasure that names no sign-in finds the person's own: the issuer the directory records and each login the app binds to them (`/internal/people/logins`, `HostAdmin.scopeSignIn`, `personLogins`).
