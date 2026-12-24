---
'@substrat-run/vertical-host': minor
---

An app can use the machine client the platform delivers as `substrat:machine` through `machineTokens({ config })`: `token(audience)` gets a `client_credentials` token for one of the team auth-server's machine APIs (`machineAudiences(issuer).scim` or `.management`). The secret is sent only to the recorded issuer's own token endpoint, read from its discovery document, and never through a redirect. An audience on another origin is refused before anything is sent. A token is kept until a minute before it expires, and neither the secret nor a token is logged or quoted in an error. `machineIssuerStandIn({ scopes })` stands in for the issuer in local development and tests.
