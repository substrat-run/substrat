---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/builder": minor
"@substrat-run/control-plane": patch
---

D-94: reaping a scope deletes the studio workspace kept for the people its app let build there: the source and its repositories, the sandboxes and the chats. It is the last step before the directory ends the scope, after the scope can no longer be restored. While a turn or a build runs in the workspace, or the studio cannot be reached, the reap is refused and repeating it finishes. A scope nobody was ever let in to build for has no workspace, and is reaped without asking the studio.
