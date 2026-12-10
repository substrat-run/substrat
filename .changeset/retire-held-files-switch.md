---
"@substrat-run/builder": patch
---

The builder no longer reads `SOURCE_HELD_FILES`: it has been on in both environments past its soak, so the held-files index is always listed where the deploy wrote one.
