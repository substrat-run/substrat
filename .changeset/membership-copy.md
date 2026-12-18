---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

contracts: `membershipCopyInput` and the `copyScopeMembership` admin action (K-82).
kernel: `HostAdmin.copyScopeMembership`, K-82's rollback copy: a person's tenant-node roles set to what a scope whose roles are its own decided, applied only at a later position, with no bound and no fence. The `_substrat_membership_copies` table and its statements.
adapter-sqlite: the directory builds `_substrat_membership_copies` and takes the copy in one transaction.
adapter-cloudflare: the directory builds `_substrat_membership_copies` and takes the copy in one unit; a tenant cut over to its own object (K-68 step 3e) refuses it.
contract-tests: `scopeMembershipContractSuite` holds the copy: a stale or repeated copy changes nothing, a refusal records no position, and the copy raises no fence.
