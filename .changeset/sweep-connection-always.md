---
"@substrat-run/control-plane-api": minor
---

An app's own connector that declares `sweepConnection` is now called once per connection on every sweep, whoever runs it, where that used to need each connection swept from its own alarm. `VerticalConnectorDeps.connectionSweep` is gone. A connection a named environment owns is still swept through that environment's own version.
