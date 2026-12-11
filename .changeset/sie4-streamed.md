---
"@substrat-run/connector-fortnox": patch
"@substrat-run/control-plane": patch
---

A ledger sweep reads a Fortnox SIE4 export as it arrives instead of holding the whole file. Apps that receive the whole file still get it in one call, and only a year that changed is held for that.
