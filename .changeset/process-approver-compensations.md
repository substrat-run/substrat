---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

Processes: a step another person approves (`approvals`, `ctx.jobs.approve`, `pass.approval(name)`, run through the approver's door), compensations run as the app on the starter's behalf when a process fails for good (`pass.step(name, fn, retry, { compensate })`), and "needs action" for a step not safe to repeat (`repeatSafe: false`, `ctx.jobs.resolve`). A waiting process parks without spending an attempt (`JobDriveReport.waiting`). A process pass now ends `done`, waits, or fails: it no longer commits a cursor part-way, and it cannot be detached.
