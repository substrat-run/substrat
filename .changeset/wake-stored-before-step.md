---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

A scope's wake stores and arms its next look before it applies what the control plane's answer asks of the scope, so a step that throws no longer leaves a look due in the past with no alarm behind it. A look stored in the past is never counted as already asked, so such a scope asks again at its next commit. The failure line names the tenant, the scope, what was due and the step, and the pass's check line names up to ten scopes it rescued.
