---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

D-88's hard cap at the free allowance, switched off: with `BILLING_ALLOWANCE_PAUSE=on` (`billingAllowancePause`), a team with no card on file whose month reaches its allowance has its background work paused until a card is added, staff clear it or the month turns. `HostAdmin.setBackgroundPause` writes `tenants.background_paused_until` onto every tenant the payer pays for (a directory column on both hosts), and a tenant provisioned under a paused team is paused too. The control plane's connector sweeps, its scheduled runs and inbound mail delivery skip a paused tenant and leave the work due (`backgroundPauseReader`); mail is still accepted and kept. The owners are mailed once (`pause`), and the allowance read carries `backgroundPause`. Apps keep serving and nothing is deleted.
