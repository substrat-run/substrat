---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane': patch
---

The lake can be a subscriber of the delivery broker (K-74, #3472). This is off by default. When the platform says so on a live scope's wake, the scope hands its events off owed to the lake as well as the recorder. The broker's lake receiver (`lakeEventReceiver`, `LAKE_RECEIVER`) asks the platform to ship that scope's events through the drain's own read, seal, ship and stamp. It counts the delivery done once the scope has stamped the event shipped, so an event already shipped by the drain is never asked for or shipped again. A platform that does not hold the lake for the broker answers `not-owned`, and the event stays the drain's. The pass skips a scope whose shipment it hands to its owner (`eventDrainDelegate`). `brokerLakeContractSuite` holds the same on both adapters. The control plane's switch is `DELIVERY_BROKER_LAKE`, off by default.
