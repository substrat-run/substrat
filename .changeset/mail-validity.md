---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

A mail request may carry `expiresAt` (#5488): until when it is still worth sending, at most 48 hours ahead. A mail with it that carries a link or a code waits for the platform's daily quota for as long as it is valid, and is refused once it has passed, so it is never sent late; `requestEmail` refuses a time that has passed or is further away. Without it nothing changes. The link or code stays in the waiting request until the mail is sent or its time passes (not about three hours), and is cleared from it when either happens. The time is checked again right before the send. The platform must be on this version before an app sets the field: an older platform refuses the mail as invalid, for good.
