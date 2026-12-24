---
"@substrat-run/model-emit": minor
---

`renderEntry` refuses a config carrying a platform-only host option (`PLATFORM_ONLY_HOST_OPTIONS`, today `declaredEntitlements`), so a generated entry never lets an app declare itself entitled.
