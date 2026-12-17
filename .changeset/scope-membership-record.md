---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

contracts: `membership.roles-changed`, a kernel-authored event a scope whose roles are its own records on the person's `membership` entity (K-82).
kernel: `recordScopeMembership` writes that event, the scope admin rows and, on a take, the removal fence at the event's id; `changeScopeRole` and `revokeScopeRoles` take a hook that runs in their transaction.
adapter-sqlite: `ownRoles` declares a host's scopes' roles their own; every scope-role door then records the write in its own transaction. Off by default.
adapter-cloudflare: `defineScopeDO`'s `ownRoles` (a boolean, or a function of env) does the same for a scope class; the tuple RPCs carry who wrote a role and for which tenant. Off by default.
contract-tests: `scopeMembershipContractSuite`, every scope-role door's write recorded at an own-roles scope and nowhere else.
