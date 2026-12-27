---
'@substrat-run/app-client': patch
---

A signal socket the scope closed with `poll` after it had opened is tried once more on the next poll tick, at a random point within 15 s of it, so a page is live again soon after a short outage and pages do not all reopen together.
