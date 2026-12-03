---
'@substrat-run/connector-fortnox': minor
'@substrat-run/control-plane': patch
---

connector-fortnox: a `sweep` call can be one part of a pass over every binding (`FortnoxCallDeps.pass`, from `fortnoxSweepPass()`), spending the pass's one budget of invoice details and one rate window. It answers the scope's part of the pass beside its poll (`swept`). `fortnoxBoundScopes` and `fortnoxSweepResultOf` list a connection's bound scopes and read the calls back as one pass. control-plane: Fortnox's scheduled sweep is one contract `sweep` call per bound scope, with the deployment's hosts and consent set carried in each call (#3377).
