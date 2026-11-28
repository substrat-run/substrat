---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/dashboard': patch
'@substrat-run/console': patch
'@substrat-run/control-plane': patch
---

The delivery broker's dead letter can be seen and acted on (#3474). A team's owner or admin finds an app's undelivered messages under Data › Dead letter, with each message's content and the receiver's error, and can resend or discard each one. Platform staff see the same entries on the console's scope page, without content. The control plane decides who sees content: only the tenant's own credential gets it, and a staff read never does. A resend or discard writes an admin-log row (`resendBrokerDeadLetter`, `discardBrokerDeadLetter`), and a read writes an access row. vertical-host serves the doors at `/internal/broker/dead-letters` (plus `/resend` and `/discard`) when a deployment passes a `deliveryBroker`. A deployment without one answers 404. A new dashboard key, `dashboard:manage-dead-letters`, is held by owners and admins.
