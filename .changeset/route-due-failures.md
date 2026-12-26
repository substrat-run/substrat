---
"@substrat-run/control-plane-api": patch
---

When a scope refuses the delivery refill a drain asks for, the control plane now writes one log line with the scope and the status, instead of dropping it silently. A deployment that predates the route is still skipped without a line, and the pass carries on either way.
