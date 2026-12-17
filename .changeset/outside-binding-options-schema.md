---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
---

An outside connector release declares the options a binding of it takes, in its manifest (`bindingOptions`: flat string, integer, number or boolean fields, #2614). The control plane checks a binding's options against that declaration before the release is called, and refuses (422) an option it does not declare or one outside its declaration; the release's own `bind` is still asked as a second check. The provider's catalog entry carries the declaration, so a connect or bind form can be drawn from it, and a move to a release that drops, changes or newly requires an option is refused. A release that declares no binding options takes none.
