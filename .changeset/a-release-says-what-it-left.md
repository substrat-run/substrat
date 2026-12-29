---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane-client": patch
"@substrat-run/cli": minor
---

A push token can no longer release a private app without the copies of other teams' installs: only a signed-in person acknowledges those (`--no-copy`). A release that changes the database says how many suspended and archived installs it did not copy. Other teams' active installs of a private app are copied before it too, are named in numbers only, and go without a copy only when acknowledged in those counts.
