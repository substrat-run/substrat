---
"@substrat-run/adapter-cloudflare": minor
---

K-68 (directory split), step 3e: `ControlPlaneDO.directoryTenantCutoverParity` now also answers `coverage`. For the tables the tenant's flag froze in, it says whether the tenant's last finished comparison actually read them: `verified`, `differs`, `incomplete` (with the tables it is not shown to have compared) or `none`. A comparison run fixes its tables when it starts, so a table the mirror switched on during the run is never read in it, yet the run can still admit a flip that freezes the table in. The flags then agree while that family's rows were never compared. The read uses only the comparison's own receipt, writes nothing, and changes no dispatch, flag or gate.
