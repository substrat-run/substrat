---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
---

D-84 as D-94 amends it: a peer binding made for a contract may name a child scope of the target app, while the child's parent is a live install, and a peer call then reaches that child. A call by name and a binding made for no contract never do. `contractBindingPlan` offers a child scope as a host to a plugin alone, and archiving a parent is refused while an install is bound to one of its children.
