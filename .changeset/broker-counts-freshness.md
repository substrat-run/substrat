---
"@substrat-run/kernel": patch
---

Keep the lake export due time for busy broker counters anchored to the first unshipped increase. Increases while a batch ships get another window and stay pending until acknowledged.
