---
"@substrat-run/kernel": patch
---

A page deep in a list costs as the first page does: `ctx.page` seeks to its cursor instead of reading the list from the start. The order, the rows and the cursors are the same, and a cursor already handed out still works.
