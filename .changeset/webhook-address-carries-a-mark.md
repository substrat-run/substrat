---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

The address an app-defined connector's provider calls carries the platform's mark, so an invented one is refused before anything is looked up. Storing a credential answers the address when the request sets `webhookAddress: true`. `connectorWebhookPath` takes the mark as its second argument. An address an app puts together itself is answered 404: read it from the platform, do not build it. A source is limited at each connection, never across them.
