---
"@substrat-run/kernel": patch
"@substrat-run/cli": patch
"@substrat-run/contracts": patch
"@substrat-run/builder": patch
"@substrat-run/control-plane": patch
---

The data-loss check before a push no longer stops at the first migration it cannot run on made-up rows. A JSON list column moved into rows with `json_each` is now checked; any other such migration is skipped and named, the ones after it are still checked, and the result stays INCOMPLETE.
