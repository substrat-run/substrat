---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Staff can read how the on-wake provision reconcile compares with the batched pass, one row per version (K-69, #3540). `GET /verticals/:slug/reconcile-parity?since=<promote>` (`readReconcileParity`, the staff client's `readReconcileParity`) counts each version's installs settled and still pending, and the receipts written in the window by the path that wrote them, under the version each receipt names. It reads the existing scope rows and admin-log receipts and wakes nothing. `PLATFORM_SWEEP_ACTOR` names the sweep's actor beside `RECONCILE_ON_WAKE_ACTOR`. The batched phase and its default are unchanged.
