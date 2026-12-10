---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/model-emit": patch
"@substrat-run/model-view": patch
---

A child scope type may declare `accepts: ['app']`, and then host code of its parent calls it as the app itself (`getChildScope` with `actor: { kind: 'app', moduleId }`), through that module's system door in the child (K-64, #2995). Off unless declared; the child's store door still takes a person only. The public `getSystemScope` and `getSystemAttachments` refuse a child its type keeps behind the parent, as `getScope` does, so the system door is no way round the declaration; schedules, job passes and relayed calls still run in every child.
