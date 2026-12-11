---
"@substrat-run/control-plane-api": minor
"@substrat-run/vertical-host": patch
---

An app's own connector that declares `sweepConnection` is now called once per connection on every sweep, whoever runs it, where that used to need each connection swept from its own alarm. `VerticalConnectorDeps.connectionSweep` is gone. An install on an earlier major, and a connection a named environment owns, are still swept one binding at a time through their own version.
