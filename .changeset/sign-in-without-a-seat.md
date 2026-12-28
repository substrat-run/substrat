---
'@substrat-run/vertical-host': minor
'@substrat-run/vertical-auth': minor
'@substrat-run/elements': minor
'create-substrat': minor
---

A sign-in that gives someone no access here ends on the host's own page (who they are signed in as, what to do) instead of back on an app page that still says "sign in"; `noAccessPage: false` opts out.
With `unbound`, `/api/me` answers `no-access` (with `ownerSeatUnclaimed`, `ownerAddressReserved`) to a signed-in person an unclaimed owner seat did not seat, instead of `needs-setup`.
`<sub-auth-gate>` says when the owner seat is reserved for the address the app was installed with, without naming it.
A scaffolded project opts in to `unbound` through `src/door.ts`.
