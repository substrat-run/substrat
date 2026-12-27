---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
---

A restore, an import or a copy into a scope runs the recorded erasures again before the scope serves: each subject erased in the scope or in the copy's source, or still owed an erasure there, is owed before the load (`listShreddedSubjects` answers them with the tombstoned ones when asked with `{ owed: true }`, `OWED_ERASURE_SUBJECTS_SQL`) and erased again in the scope's own tables and spine copies, one transaction each, and until that is done nothing restored leaves the scope by any path (a call, the drain to the lake, a delivery, a job, an export, a snapshot or a move). The restore reports `erasuresReapplied`, `incomplete` with one `restore.erasure` ops-failure entry when erasing again failed, and `erasuresAfterServing` when an older deployment was erased after its load; the next call, wake or restore finishes an incomplete one. While it is unfinished every caller is told one fixed sentence (`OWED_ERASURE_REFUSAL`), the cause reaching only the scope's log and the ops entry as a code or class (`erasureFailure`, `erasureFailureClass`); calls inside `OWED_ERASURE_RETRY_GAP_MS` after a failed pass are refused without trying again, and the Durable Object retries on a back-off from 60 s to an hour (`owedErasureBackoffMs`) that starts over under other code. A list longer than one call is staged in pages (`OWED_ERASURE_STAGE_MAX`, `stageOwedErasuresLocal`, `/internal/owe-erasures`). `restoreErasureContractSuite` holds every adapter to it, and `erasureMod` is exported.
