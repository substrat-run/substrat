---
'@substrat-run/contracts': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/cli': minor
---

contracts: the connector recording format, `scrubRecording`, `DEV_CONNECTORS_ENV` and `devConnectorModeOf`.
adapter-sqlite: `devConnectorNetwork`, a local connector run's network: live, recorded to `.data/`, or replayed from a recording.
cli: `substrat dev --connectors record|replay`, and `substrat recording scrub` to make a recording fit to commit.
