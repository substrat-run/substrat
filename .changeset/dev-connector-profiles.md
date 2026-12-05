---
'@substrat-run/adapter-sqlite': minor
'@substrat-run/vertical-host': minor
---

`devConnectorProfiles` in `@substrat-run/adapter-sqlite` answers a local run's connector calls from a recording selected per call, one per exact tenant, app, environment and scope, in memory or a scrubbed file; a call no profile is keyed for, or a request its profile did not record, is refused, never sent. `localConnectorCalls` in `@substrat-run/vertical-host/connectors` takes it as `fetchFor`, opt-in, and its target may carry the call's `tenantId` and `scopeId`; without `fetchFor` every call is sent on `fetch`, as before.
