---
'@substrat-run/contracts': minor
'@substrat-run/connector-scrive': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane': patch
---

The connector call contract has an `activity` role: a console's read of one connection that asks the provider, connection-level like a probe, carrying the console's `source` and `live` switches and answering `connectionActivity` (#3377). Scrive's archive read and its live join are now such calls: `runScriveCall` serves `activity` in process, with the ledger handed beside the call, and reads through the connection the call carries (`ScriveInspection.connection` replaces `open()`). The ledger alone is still read with nothing opened. A vertical-defined connector refuses an `activity` call. What the console shows is unchanged.
