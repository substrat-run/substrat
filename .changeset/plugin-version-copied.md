---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
---

A promote that brings another version of the plugin inside an app copies the plugin's data first, and is refused when it cannot. No other upload of the app changes the plugin's version where a scope holds data of it (D-84).
