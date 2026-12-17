---
'@substrat-run/control-plane': patch
'@substrat-run/adapter-cloudflare': patch
---

K-69: the lake drain is the scheduled pass's, fixed in code (`LAKE_DRAIN_OWNER`), and `SCOPE_WAKE_PHASES` is no longer read. A scope's own kick for its lake is answered `pass` and ships nothing, whatever value an environment still holds, and the `scope-wake-check` line no longer carries a lake count. A scope whose lake its broker owns (`DELIVERY_BROKER_LAKE`) is shipped from its drain object as before.
