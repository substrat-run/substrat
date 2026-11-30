---
'@substrat-run/kernel': minor
'@substrat-run/contracts': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
---

Scope types at push and promote (#2993 part 4). The permission registry a push carries now includes the vertical's declared scope types (`registry.scopeTypes`, left out when it declares none, so no existing permission digest moves). `substrat push` and the control plane refuse types that do not hold together, a type naming a scope store `runtimeNeeds.scopeStores` does not declare, and a declared scope store no type names. A module-less coordinator judges a provision of a vertical's typed scope by the types its deployed version declares, and records the type. A promote, or an in-place serve, of a version that leaves out a type some scope of the vertical holds is refused, whatever is acknowledged. The permission diff lists each scope type that changed, and `substrat promote` names the scope types each migration runs on.
