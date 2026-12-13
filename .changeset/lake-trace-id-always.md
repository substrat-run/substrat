---
'@substrat-run/control-plane': patch
'@substrat-run/contracts': patch
'@substrat-run/kernel': patch
'@substrat-run/control-plane-api': patch
---

The events lake always carries each event's trace id, and a trace read always looks for a trace's events there: the setting that turned it on while the lake's stream was recreated is gone.
