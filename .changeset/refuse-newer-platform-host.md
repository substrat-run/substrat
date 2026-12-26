---
"@substrat-run/cli": patch
---

Where the platform host is packaged, a release whose `@substrat-run/platform-host` is a newer minor or major than the app's own `@substrat-run/adapter-cloudflare` is refused, and the message gives one command, for the app's package manager, that raises every package of the fixed group the app declares to the host's version. A newer patch alone passes. The check runs when the host is packaged, which for an app the platform builds is its build after the upload; it does not run before the upload.
