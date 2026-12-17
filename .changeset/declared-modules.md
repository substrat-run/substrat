---
'@substrat-run/kernel': minor
'@substrat-run/contracts': minor
---

A module as data, for a host that registers it without its code (Track B, scope-facets.md §9): kernel's `moduleDeclarationOf` turns a registration into one JSON value, `moduleDeclaration` parses it back, and `declaredModuleRegistration` makes the registration a host takes from it, in which every piece of code refuses, naming the facet; `boundOperationFactsOf` and `declaredOperations` are its operations half. Contracts' `declaredOperationInputs` builds the inputs map such a registration carries. Nothing reads a declaration yet.
