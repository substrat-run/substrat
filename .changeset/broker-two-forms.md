---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

- adapter-cloudflare: `registerSupervisedDeliveryBroker(supervisor, { keepObjectBrokers: true })` runs each broker object in one form, chosen when it is constructed (`chooseBrokerForm`): one already holding rows stays the object broker, and every other runs through the supervisor.
- control-plane-api: the push refuses a two-class bundle whose adapter does not keep those brokers, and records `platformBrokerFacet`. A promote, a serve in place or an environment serve of a version without the broker facet, onto a script whose current version has it, is refused.
- contracts: `platformBrokerFacet` on the stored manifest, and `PLATFORM_BROKER_TWO_FORMS_KEY`.
