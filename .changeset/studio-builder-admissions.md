---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
---

D-94: each studio admission is written to the admin log of the tenant holding the scope (`admitStudioBuilder`, admin action `admitStudioBuilder`), naming the scope, the app, the version that answered and the login's issuer and subject; the directory lake keeps only the app and the version. An app's `allowed` answer is returned only once its row is written.
