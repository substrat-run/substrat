---
"@substrat-run/control-plane": patch
---

A named environment given connections of its own (D-83, #3530 step 6) now looks organisation numbers up in Bolagsverket through a Bolagsverket connection of its own, and never the tenant's, which is production's. The upsert relay stores such a connection for the environment's scope alone (`environmentOwned`); the scope binds it through the binding relay, and a scope's own connection binds that scope alone; and the dispatch (`ownDispatch`) opens that connection alone and lands the answer through it into that scope. An install's lookup does not change.
