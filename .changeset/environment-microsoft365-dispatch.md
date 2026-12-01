---
"@substrat-run/control-plane": patch
---

A named environment given connections of its own (D-83, #3530 step 6) now writes Microsoft 365 channel files through a Microsoft 365 connection of its own, and never the tenant's, which is production's. The upsert relay stores such a connection for the environment's scope alone (`environmentOwned`); the scope binds its own folder through the binding relay; the dispatch (`ownDispatch`) opens that connection alone; and the sweep reads the folder back into that scope while the choice stands. The tenant's mail is resolved among the tenant's connections alone. An install's write, bind, sweep and mail do not change.
