---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane": patch
---

A provider consent round started from an app is asked for by writing (K-58 step 6, #3374). The operation calls `requestConnect(ctx, { provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` after its permission check, and the worker redirects to `connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`, the platform's own page, which reads the request out of the scope, spends it once and starts the round. No platform credential is used. `requestConnectUrl` is deprecated; the route it calls stays accepted until K-58 step 7.
