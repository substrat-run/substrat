---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/kernel': patch
---

A promote that brings another version of the plugin inside an app copies the plugin's data first, and is refused when it cannot, unless staff name the install and a reason (`acknowledge.pluginNoCopy`). An older version over newer data is refused. No other upload of the app changes the plugin's version where a scope holds data of it (D-84).
