---
'@substrat-run/connector-bolagsverket': patch
---

The Bolagsverket connector's own script observes its calls against where the client secret may go (D-81): a request that carries the secret off its bound host is logged as a `credential-binding` line, never refused, and every call is still sent and recorded. The `@substrat-run/kernel` peer floor rises to 0.222.0, the first release with an observing `credentialBoundFetch`.
