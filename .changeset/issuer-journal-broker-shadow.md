---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/demo-auth-server": patch
"@substrat-run/control-plane": patch
"@substrat-run/docs": patch
"@substrat-run/boundary-lint": patch
---

The Auth Server's mail journal is compared with its delivery broker in shadow (#3695): the drain's pending read tells a deployment its broker mode (`listPlatformRequests` takes it), the issuer hands each new mail intent to its broker with ids and times only, and its deployment answers the staff comparison at `/internal/delivery-comparison`. `@substrat-run/adapter-cloudflare/delivery-broker` exports the broker class on its own, for a deployment that runs no scope object.
