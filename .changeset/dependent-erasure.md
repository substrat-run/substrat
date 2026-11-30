---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/vertical-host": minor
"@substrat-run/vertical-auth": minor
"@substrat-run/dev-issuer": minor
"@substrat-run/docs": patch
"@substrat-run/demo-notes": patch
"@substrat-run/control-plane": patch
"@substrat-run/dashboard-web": patch
---

An erasure at the app a tenant's people come from reaches every app that takes its people from it (K-63). The control plane's subject erasure asks each dependent's door (`/internal/people/erase`, which `workerDoor({ people })` serves, and `devPeople().erase` locally) to remove the person's login and seat rows, the roles seated for them and their logins' links. The receipt's new `dependents` names each one and its outcome; one that does not answer is `outstanding`, kept by the platform and asked again by the scheduled pass until it answers, and never reported as erased before then.
