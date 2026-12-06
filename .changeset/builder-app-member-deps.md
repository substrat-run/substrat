---
'@substrat-run/builder': patch
---

A hosted build of a vertical in a pnpm workspace builds the dependencies of every workspace member inside the vertical's directory, its app included, before the declared build runs. An app depending on a package the vertical itself does not (demos/todo's app and `@substrat-run/elements`) failed its type check with a 422.
