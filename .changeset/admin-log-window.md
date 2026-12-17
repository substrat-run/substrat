---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
---

K-70: the admin log can be pruned to a window of its own, with no default: the sweep takes per-data-set windows and never prunes the admin log on the general one, the prune gate allows it only once named, archived whole, given a window and read `on`, and history reads and the census cut at that window. The sweep's prune also runs on a pass whose outbox is empty.
