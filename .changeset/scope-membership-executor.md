---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

contracts: `membership.roles-changed` carries `causedBy`, the request a scope-level executor write answers.
kernel: `registerMembershipExecutor` takes `level: 'scope'` on a host that declares its scopes' roles their own (K-82): an add or a removal is effected in the scope it was asked in, with the fence, the bound and the role in one task, and a retry finds its own record. `orgs: 'join'` is refused at that level.
adapter-sqlite: an `ownRoles` host effects a scope-level executor's adds and removals in the scope.
adapter-cloudflare: an `ownRoles` scope class effects them in its own object; `CloudflareScopeHost` takes `ownRoles` to declare it.
contract-tests: `scopeMembershipContractSuite` holds the scope-level executor: fenced adds through every removal door, no skew, every role taken, a committed retry writing nothing new.
