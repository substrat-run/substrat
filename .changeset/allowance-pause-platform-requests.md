---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

D-88: while a team's background work is paused at its free allowance, the platform-intent drain leaves its app's mail, connector calls and queued peer calls pending, unsettled and spending no attempt, and runs each once on the first drain after the pause ends (`backgroundPause` on `drainScopePlatformRequests`, `drainAllowancePause`, `allowancePauseHolds`). Every other kind runs as before, and the sign-in issuer's and the billing app's scopes are never held. The tenant's pause is read only while `BILLING_ALLOWANCE_PAUSE` is on, once per drain, so a team that is not paused drains as it did.
