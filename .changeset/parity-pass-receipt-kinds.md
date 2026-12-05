---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

The reconcile parity read splits the batched pass's receipts by why it wrote them (K-69, #3540). Each version row of `GET /verticals/:slug/reconcile-parity` carries `passReceiptKinds`: the installs whose pass receipt was a first receipt, a follow-up, behind on a receipt, or unjudged, each judged from the admin-log row before it on the install, with at most 200 such reads a reading. For the app left to the wake, only `behind` is work the wake owns. The kernel exports `SWITCH_ACTIONS`.
