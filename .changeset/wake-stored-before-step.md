---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

A scope's alarm steps arm their own recovery when they throw, instead of leaving the scope to wait for the control plane's pass. The wake stores and arms its next look before it applies what the answer asks of the scope, and a look stored in the past is never counted as already asked, so a stuck scope asks again at its next commit. A due alarm that throws before it keeps its record, a handoff retry that throws, and an alarm prune that cannot judge each arm their next look; arming the live expiry has its own catch, so a throw there no longer skips the other steps. Each failure line names the scope, and the pass's check line names up to ten scopes it rescued.
