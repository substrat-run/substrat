---
'@substrat-run/model-view': patch
'@substrat-run/cli': patch
'@substrat-run/control-plane': patch
---

The bump classifier compares `anyOf`, `oneOf` and `allOf` alternatives as sets (#3569): reordering a union ranks no change, a removed or added alternative is ranked by which way it bends, and a `oneOf` change ranks below major only where its branches provably cannot overlap. `substrat changeset`, `lint:changeset-bump` and the promote check of a listed app all gain it.
