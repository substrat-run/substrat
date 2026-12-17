---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

kernel: `registerMembershipExecutor`'s `copy` (level `'scope'` only) sends K-82's rollback copy after every recorded membership write, journaled as delivered only once it lands; `membershipCopiesOwed` is the switch-off read. `ScopeHost.executorOwed` lists the events an executor has not delivered, and `ExecutorScope.scopeMembershipOf` reads a person's scope roles with their position.
adapter-sqlite: `executorOwed` and `scopeMembershipOf`.
adapter-cloudflare: `executorOwed` and `scopeMembershipOf`, each one task of the scope's object.
contract-tests: `scopeMembershipContractSuite` holds the delivered copy: every write copied, a copy that has not landed owed until its retry lands.
