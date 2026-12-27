---
'@substrat-run/elements': minor
---

`<sub-filter-bar>`: the views, equality filters and search of a read, bound to a `TableQuery` and usable outside the table. It is the table's own toolbar, moved out so the table draws it rather than a copy; the table looks and behaves as before, and also takes a `query` set after its first read. It keeps no query: it sends the next one (`sub-filter-change`) for whoever holds the state. At `@substrat-run/elements/filter-bar` and `/filter-bar-model`; `FilterBarLabels` and `registerFilterBarLabels` for its words.
