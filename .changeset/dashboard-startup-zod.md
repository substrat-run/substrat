---
'@substrat-run/dashboard': patch
---

The dashboard deploys again: its startup was over Cloudflare's CPU limit, and now takes about half the CPU it did. Its schemas are built with zod 4.6, which builds each one in a third of the time, and the bundle carries one copy of zod instead of two.
