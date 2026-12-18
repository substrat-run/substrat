---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

kernel: `HostAdmin.seatScopeRoleUnlessRemoved` and `scopeMembershipTakenIn`: a scope role is seated only while the person's latest membership record at the scope is not a take, judged in the seat's own unit (K-82).
adapter-sqlite: the conditional seat, in the scope's role unit.
adapter-cloudflare: the conditional seat, through the scope object's `writeRoleTupleUnlessRemoved`.
contract-tests: `scopeMembershipContractSuite` holds that the conditional seat refuses after a removal at the scope and seats after a later grant.
