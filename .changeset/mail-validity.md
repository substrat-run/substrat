---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

A mail request may carry `expiresAt` (#5488): until when it is still worth sending, at most 48 hours ahead. A mail with it that carries a link or a code waits for the platform's daily quota for as long as it is valid, and is refused once it has passed, so it is never sent late; `requestEmail` refuses a time that has passed or is further away. Without it nothing changes. Deploy the platform before any app sets the field: a platform older than this refuses the mail as invalid.
