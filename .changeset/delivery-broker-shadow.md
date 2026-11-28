---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

The delivery broker in shadow beside the drain, and a switch that makes it the real path for a tenant (K-74, A5, #3471). Both switches are per tenant and off by default.
A scope hands off only while the control plane tells it, on its wake's answer, that its tenant is in shadow or live; going on starts after what the scope already holds. In shadow the broker delivers every message to a recorder that keeps ids, types and times, never a body, and nothing else runs. Live, intents are also owed to a receiver that asks the platform's drain to run them; events keep their existing path. Which receivers a message is owed is fixed by the mode it was handed off under, so switching either way with messages in flight loses none and runs none twice.
Kernel: `ShadowRecorder`, `compareDeliveries`, `liveIntentReceiver`, `receiversFor`, `witnessQueries`, `DELIVERY_HANDOFF_ENV`; `DeliveryBroker.handOff` takes the mode and the comparison window's start; step 5 of `BROKER_SCHEMA`.
adapter-cloudflare: `definePlatformDeliveryBrokerDO`, registered by `defineScopeDO` for the class the platform supplies; `applyDeliveryMode`, `deliveryWitness` and `intentDeliveryState` on the scope; `SUBSTRAT_DELIVERY_HANDOFF=always` keeps the earlier behaviour for a script with no control plane. adapter-sqlite: `deliveryHandoff`, `applyDeliveryMode`, and the shadow options on `InProcessDeliveryBroker`.
control-plane-api: the uploader supplies `SubstratDeliveryBrokerDO`, bound as `SUBSTRAT_DELIVERY_BROKER`, to a version whose kernel registers a broker, decided at push and recorded as `platformBroker`; `GET /delivery-broker/comparison` reads a tenant's comparison for staff. vertical-host answers it at `/internal/delivery-comparison`.
The control plane reads `DELIVERY_BROKER_SHADOW` and `DELIVERY_BROKER_LIVE`. `brokerShadowContractSuite`, run by both adapters.
