---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

kernel: `withoutTenantRoles` drops a person's role tuples held at the tenant node, the read rule of a scope whose roles are its own (K-82).
adapter-sqlite: a host with `ownRoles` reads no tenant-node role when it checks a scope.
adapter-cloudflare: a scope whose roles are its own reads no tenant-node role from its directory.
contract-tests: `scopeMembershipContractSuite` holds that a tenant-node role confers nothing at an own-roles scope, while a tenant-level grant of one permission still does.
