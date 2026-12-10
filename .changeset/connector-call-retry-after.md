---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A failed connector call may say how long the refuser asked to be left alone (`retryAfterSeconds`, at most a day), and `connectorCallFailureOf` reads it off a throw's `retryAfter`. `ConnectorCallFailed` holds it as `retryAfter`, where the email relay reads a sender's, so a send that answered its throttle is retried no sooner than one that threw it.
