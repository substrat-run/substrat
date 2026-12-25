---
'@substrat-run/control-plane': patch
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

Suspending an app turns its machine client off at its team auth-server, and unsuspending turns the same client on again, with the same id and secret: nothing is deleted or registered anew. The suspend happens even when the auth-server cannot be reached; it then answers 502 and the same request repeated finishes the client. A client an operator had disabled stays disabled after the resume. New issuer verb `PATCH /internal/machine-client` (`machineClientPause`).
