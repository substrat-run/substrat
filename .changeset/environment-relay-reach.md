---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/router": patch
---

#3491 (D-83): a named environment's broker relay is carried only from an environment given connections of its own. The directory's peer answer says an environment caller's connection reach (`connectionReachIn`), its subscribers read answers an environment with none as a preview, and the router refuses a relay from one, so an environment given no connections, or taken back to none with messages still owed, sends nothing. Peer calls are unchanged.
