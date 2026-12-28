---
'@substrat-run/control-plane-api': patch
---

A peer-call read continuation that starts before what the log store keeps is read from the oldest point kept, never clear, and says where it was cut (`clamped`). A log store error's words have an account id cut out before they reach the error or a read's parts.
