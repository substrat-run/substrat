---
'@substrat-run/kernel': patch
---

Business volumes (`readOperationSeries`) count an event whose id ran ahead of its time by more than a minute (a host clock stepped back, a scope loaded from one): the key range starts at the window and the window's end is judged by the event's time alone.
