---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/builder": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

D-94: reaping a scope deletes the studio workspace kept for the people its app let build there: the source and its repositories, the sandboxes and the chats. It is the last step before the directory ends the scope, after the scope can no longer be restored. While a turn or a build runs in the workspace, or the studio cannot be reached, the reap is refused before it backs up or wipes anything. A scope nobody was ever let in to build for has no workspace, and is reaped without asking the studio. A reap asked again with a backup after an earlier try was cut short still takes no second one, and its refusal now names the backup the earlier try stored. The dashboard's Delete and Retire then finish with that backup instead of failing.
