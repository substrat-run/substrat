---
'@substrat-run/adapter-cloudflare': patch
---

The container pass box sets the container's inactivity timeout. Without it the runtime stopped a pass's container a minute or two after the box went idle, and the box is idle while its pass runs (the container talks to the door, not the box). So every pass longer than that was killed mid-work, and so were its child processes. An `encode` of a 48-minute episode failed with ffmpeg killed and no error text. The timeout now covers the pass's deadline plus the grace after it ends, capped at the runtime's 6 hours, and a box that restarts sets it again.
