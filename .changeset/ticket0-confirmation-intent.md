---
'@substrat-run/demo-ticket0': major
---

The signup confirmation mail is an email intent (#3374 B1). `ticket0/submit-signup` queues it with `requestEmail` in its own transaction, with `clearOnSettle` (#3568), so a signup that rolls back sends nothing and the confirm link leaves the scope's journal once the send is over. The worker no longer calls the control plane's email relay for it. The operation takes `publicOrigin` (the desk's routed origin, from the host) and no longer returns `confirmToken` or `unsubscribeToken`: the tokens go into the mail and nowhere else. A burst that would exceed the scope's pending-intent room is refused `rate_limited` before anything is written. The local dev server writes the mail to `.data/outbox` instead of printing the links.
