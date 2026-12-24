---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

D-88: a team held at the serving ceiling has its background work wait as a paused team's does. `HostAdmin.backgroundHoldOf` reads the tenant's own row for the later of its pause and its hold, in one read, and the schedule pass, the connector sweeps and inbound mail's delivery skip the tenant through it, leaving the work due. The platform-request drain reads the same while `BILLING_ALLOWANCE_PAUSE` or `BILLING_SERVING_CEILING` is on. A hosted app's scopes are delivered the hold with their lifecycle (`ScopeLifecycle.heldUntil`, moved with the tenant's revision), which holds their background doors and refuses no write. With both switches off nothing is held and nothing extra is read.
