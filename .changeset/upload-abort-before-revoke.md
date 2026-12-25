---
'@substrat-run/kernel': minor
'@substrat-run/contracts': patch
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

A host takes `beforeConnectionsEnd`, work done as a connection just before it ends: run before a revoke, before a team turns `deleting` and before a scope is archived, outside any transaction, bounded in time, and never able to stop the change. The control plane uses it, with uploads switched on, to abort the open uploads it started in a customer's storage (`endSourceUploads`), and an unbind does the same for its scope first. A team's delete and an archive run it only when the directory will admit them, and an archive runs it for each child archived with it too. An upload it could not abort is settled `source_disconnected` and left to the customer's lifecycle rule, and the expiry clean-up stops retrying an upload whose binding or scope stays gone after three alarms (`left` in its report). A switch of a folder to read now aborts its open uploads too, after `read` is written, keeping one the storage refused for the alarm to retry. Only the person who connected a team connection may let an app upload to it, whether it is shared with the app or bound there by an every-install landing; an app's own connection keeps the app's integrations key as the rule.
