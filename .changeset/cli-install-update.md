---
'@substrat-run/cli': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

`substrat install <slug>` installs an app the workspace owns at its prod version, and `substrat update <slug|scopeId>` moves an install to the current prod version, with no visit to the dashboard. Both require the signed-in person to have permission to manage apps in the selected workspace. A resumed binding reports an unknown owner-seat reservation. An install that needs a choice the workspace leaves open is refused, naming the flag that makes it; an update that would break another install's imports is refused with the listing, unless `--ack-export-break`. Running `substrat install` again finishes an install an earlier attempt left part way. Installs made this way appear in the dashboard's Apps list once they finish. The kernel exports the home-scope rule over scope rows already read (`homeScopeAmong`, `isHomeScopeCandidate`).
