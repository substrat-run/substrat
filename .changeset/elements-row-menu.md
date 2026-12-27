---
'@substrat-run/elements': minor
---

`<sub-entity-table context-menu>`: a menu of the row's actions at a right-click, the menu key or a long touch press, with the browser's own menu kept for links, inputs and selected text, and a danger action asking first (the row's buttons do not ask, so an app that asks inside `run()` asks twice from the menu). `RowAction.allowed(row)` (synchronous) narrows it per row. `<sub-row-menu>` at `@substrat-run/elements/row-menu` and `/row-menu-model`; `registerRowMenuLabels` for its words.
