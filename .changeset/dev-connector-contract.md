---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
---

contracts: `DEV_OUTBOUND_ENV` and `devOutboundOf`, the declared outbound hosts `substrat dev` hands a dev process.
vertical-host: `localConnectorCalls`, `heldToOutbound`, `connectorDoorOf` and `mountConnectorCalls`, so a local run calls a connector through the routes a deployment serves, held to the declared hosts.
control-plane-api: `devConnectorPlatform`, the control plane's connector proxy run over a dev server's SQLite host.
cli: `substrat dev` hands the dev script `substrat.outbound` as `SUBSTRAT_DEV_OUTBOUND`.
