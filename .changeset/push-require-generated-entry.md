---
"@substrat-run/cli": minor
"@substrat-run/docs": patch
---

`substrat push --require-generated-entry` (or `SUBSTRAT_REQUIRE_GENERATED_ENTRY=1`) refuses a vertical whose worker entry is written by hand, naming how to declare `substrat.entry`; off by default, so a hand-written entry still pushes.
