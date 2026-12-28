---
'@substrat-run/control-plane-api': minor
---

The peer-call read takes a window wider than a day a day at a time, one after another, and adds the days into one answer. A day the log store does not answer is named with its cause, leaves the answer unclear, and names the window to continue from (`since`, `until`). The reader's log store failures now carry the store's own status and words, and its peer-call queries run three at a time.
