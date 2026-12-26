---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The routes that mark or clear a scope's copy mark, stamp or reopen drained events, re-drive an intent or a delivery, settle an intent, grant or revoke a connection's key, and move an import cursor (`mark-copy`, `clear-copy-mark`, `mark-drained`, `redrain-events`, `platform-requests/retry`, `executor-deliveries/retry`, `platform-requests/settle`, `connector-grant`, `connector-entity-grant`, `connector-revoke`, `import-cursor`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.
