---
'@substrat-run/contracts': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
'@substrat-run/dashboard-web': patch
---

Mail-in works with a Gmail automatic forward (#3563): Gmail's forwarding confirmation, when proven to come from Google, is admitted past an allowlist and held on the address (`MailInAddress.forwardingConfirmation`: the code and the asking address, never the link) instead of landing in the app, and the dashboard's Inbound email card shows the code. An allowlist entry for a whole address now also admits its `+` subaddresses on the SPF-proven envelope sender, which is how Gmail sends a forward.
