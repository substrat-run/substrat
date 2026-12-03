---
'@substrat-run/adapter-cloudflare': patch
---

The directory cut-over gate (K-68 step 3e) refuses a flip unless the tenant's last finished comparison read every table the flip freezes in (#3842). A comparison run fixes its tables when it starts, so a table the dual-write switched on while the run walked was never compared for a tenant the run reached afterwards, yet that tenant passed the gate's "finished after every table" check. `DirectoryCutover.refusal` now reads the comparison's receipt (`DirectoryVerify.receiptOf`) and refuses, naming the tables, when any `CUTOVER_TABLES` entry is missing from it, and refuses "compare again" when no row keeps the tables it compared (it finished in an earlier run). No switch or flag changes, and no tenant is flipped.
