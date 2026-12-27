---
'@substrat-run/adapter-cloudflare': patch
---

A scope move whose paused copy gets no further for 15 minutes counts as a failed try. A second stall in a row stops the move. Each stop is logged once, and the next call arms a registered move that no alarm covers.
