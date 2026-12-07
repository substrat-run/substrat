---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': patch
---

A container pass's record goes to the lake (D-85, K-70), behind the pass-record switch that is off by default (`SUBSTRAT_PASS_RECORDS=on`, `passRecords` on the pure host). Each close of a pass record is announced in its own transaction by a kernel-authored `job.pass-ended` event (`jobPassEndedPayload`, frozen at schemaVersion 1: the pass, its run, app and version, runtime and instance type, start, end, duration, outcome and egress per host). The claim that takes a vanished pass's run over closes its record as `lost` at its last stamp in its transaction. The platform's pass box counts each request its container sends out on the open record, by host (`_substrat_job_pass_egress`, at most 100 hosts a pass, the rest under `*`), through the scope host's new `recordContainerPassEgress`. The kernel exports `closeJobPass`, `loseVanishedJobPasses` and `recordJobPassEgress`, which both adapters' job stores run.
