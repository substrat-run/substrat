---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane': patch
---

An email intent can ask for its message to be cleared once it settles (#3568). `requestEmail` takes `clearOnSettle: true`, and `clearAlso` naming `fromName`, `attachments` or `about`. When the send is sent, refused, dead-lettered, settled inert on a preview or settled "not carried" by a copy, the kernel replaces its `subject`, `html` and `text` (and those fields) with a `_substratCleared` marker, in the transaction that records the outcome. The row keeps who asked, to whom, when and how it ended. A flagged intent is handed to the delivery broker already cleared. Kernel: `clearedEmailPayload`, `clearSettledEmailIn`, `CLEARED_EMAIL_MARKER`. The control plane's email handler accepts the new fields; deploy it before a vertical sends them.
