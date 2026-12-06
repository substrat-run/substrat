---
'@substrat-run/elements': minor
---

`<sub-entity-table>`: a "Load more" that succeeds after a failed one clears its problem; rows are numbered across pages, and while more rows wait `aria-rowcount` is the server's total + 1 when it gave one and no tree level is open, otherwise -1; `sub-cursor-move` and `select-follows-cursor`; Tab lands on the row the cursor last stood on, or on the first selected row if the cursor has not been in the table. Shift+Down on the last row extends the selection over the row it loads, and a later page's count replaces the first read's. `EntityTableModel.more()` resolves whether it appended a batch. `controls` adds `wa-details`, `wa-tree` and `wa-tree-item`.
