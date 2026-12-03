---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/builder': patch
---

A platform build can be reported to GitHub as check runs (#2957): one per stage (`substrat/build`, and `substrat/typecheck` and `substrat/test` once the project's own script ran), mapped from the build's record and written through the team's GitHub connection at `POST /source/github-check-runs` as an upsert keyed by build and stage. Summaries are the platform's own sentences; what a build printed reaches a check only on a private repository. Behind the builder's `GITHUB_CHECK_RUNS` switch, off by default, for accepted builds of a pinned revision of a GitHub project.
