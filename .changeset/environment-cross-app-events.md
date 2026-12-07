---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/router': patch
---

Cross-app events per environment (D-83, #3530; K-74). Behind the router switch that carries relays between environments (`ENVIRONMENT_BROKER_RELAY=on`), the directory answers a named environment's broker which apps subscribe to an event type it exports: the apps whose pair of that environment (the environment of its name, or the one it was paired with) is live and runs a version that imports the type, never an app's production install (`readRelaySubscribers`, `ControlPlaneDO.relaySubscribers` and `createRelaySubscribersReader` take `{ environments }`). Off, such a caller is answered as every preview is, with nobody.
