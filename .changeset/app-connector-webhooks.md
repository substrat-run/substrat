---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
---

An app-defined connector may declare a webhook (`webhook: { scheme: 'github' | 'slack-v0', secretField, handle }`): the platform verifies the provider's call with a secret the app's code never reads, bounds its size (and, for `slack-v0`, its age), answers a repeat it still remembers without running it (up to a day for `github`, ten minutes for `slack-v0`, the last 500 per connection, so a landing must be safe to repeat), answers the provider and only then hands the app the verified delivery, landing what it answers per scope. Behind `CONNECTOR_WEBHOOKS`, off in every environment (#4806, D-100).
