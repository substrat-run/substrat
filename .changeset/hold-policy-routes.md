---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The routes that deliver a scope's lifecycle, revoke one entity grant or capability, move one member's role, remove one member, take back one seat, switch a schedule and read the two switch statuses (`lifecycle`, `entity-grants/revoke`, `capabilities/revoke`, `members/role`, `members/remove`, `role-seats/take-back`, `system-switch`, `system-grants`, `peer-grants`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.

With the switch off, a host from before the twin of a member door serves it by its plain method, as it did. A held call also carries no attribution beyond the one it was signed for.
