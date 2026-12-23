CI is failing on PR #5046 "feat(control-plane,control-plane-api): a credential's host binding is the only path (D-81)" (orchestrator/substrat-15/d81-binding-only-path → main).

Failed: test (shard 6/6) (failed)
Failure URL: https://github.com/substrat-run/substrat/actions/runs/51379121811/job/158743910863

Log tail (last 20 lines):
```
2026-12-23T16:30:50.9989866Z [command]/usr/bin/git config --local --name-only --get-regexp ^includeIf\.gitdir:
2026-12-23T16:30:51.0022545Z includeif.gitdir:/home/runner/work/substrat/substrat/.git.path
2026-12-23T16:30:51.0023644Z includeif.gitdir:/home/runner/work/substrat/substrat/.git/worktrees/*.path
2026-12-23T16:30:51.0024875Z includeif.gitdir:/github/workspace/.git.path
2026-12-23T16:30:51.0025672Z includeif.gitdir:/github/workspace/.git/worktrees/*.path
2026-12-23T16:30:51.0031811Z [command]/usr/bin/git config --local --get-all includeif.gitdir:/home/runner/work/substrat/substrat/.git.path
2026-12-23T16:30:51.0059569Z /home/runner/work/_temp/git-credentials-768bc730-d83e-4b35-8f81-e671d0c1a67b.config
2026-12-23T16:30:51.0070111Z [command]/usr/bin/git config --local --unset includeif.gitdir:/home/runner/work/substrat/substrat/.git.path \/home\/runner\/work\/_temp\/git\-credentials\-768bc730\-d83e\-4b35\-8f81\-e671d0c1a67b\.config
2026-12-23T16:30:51.0120900Z [command]/usr/bin/git config --local --get-all includeif.gitdir:/home/runner/work/substrat/substrat/.git/worktrees/*.path
2026-12-23T16:30:51.0148705Z /home/runner/work/_temp/git-credentials-768bc730-d83e-4b35-8f81-e671d0c1a67b.config
2026-12-23T16:30:51.0161623Z [command]/usr/bin/git config --local --unset includeif.gitdir:/home/runner/work/substrat/substrat/.git/worktrees/*.path \/home\/runner\/work\/_temp\/git\-credentials\-768bc730\-d83e\-4b35\-8f81\-e671d0c1a67b\.config
2026-12-23T16:30:51.0202049Z [command]/usr/bin/git config --local --get-all includeif.gitdir:/github/workspace/.git.path
2026-12-23T16:30:51.0230235Z /github/runner_temp/git-credentials-768bc730-d83e-4b35-8f81-e671d0c1a67b.config
2026-12-23T16:30:51.0238431Z [command]/usr/bin/git config --local --unset includeif.gitdir:/github/workspace/.git.path \/github\/runner_temp\/git\-credentials\-768bc730\-d83e\-4b35\-8f81\-e671d0c1a67b\.config
2026-12-23T16:30:51.0293078Z [command]/usr/bin/git config --local --get-all includeif.gitdir:/github/workspace/.git/worktrees/*.path
2026-12-23T16:30:51.0320767Z /github/runner_temp/git-credentials-768bc730-d83e-4b35-8f81-e671d0c1a67b.config
2026-12-23T16:30:51.0332023Z [command]/usr/bin/git config --local --unset includeif.gitdir:/github/workspace/.git/worktrees/*.path \/github\/runner_temp\/git\-credentials\-768bc730\-d83e\-4b35\-8f81\-e671d0c1a67b\.config
2026-12-23T16:30:51.0371102Z [command]/usr/bin/git submodule foreach --recursive git config --local --show-origin --name-only --get-regexp remote.origin.url
2026-12-23T16:30:51.0660272Z Removing credentials config '/home/runner/work/_temp/git-credentials-768bc730-d83e-4b35-8f81-e671d0c1a67b.config'
2026-12-23T16:30:51.0821036Z Cleaning up orphan processes
```

Failed: test (failed)
Failure URL: https://github.com/substrat-run/substrat/actions/runs/51379121811/job/158759333648

Log tail (last 20 lines):
```
2026-12-23T16:36:12.2069588Z   TURBO_CACHE: local:rw,remote:r
2026-12-23T16:36:12.2070666Z   TURBO_TELEMETRY_DISABLED: 1
2026-12-23T16:36:12.2071696Z   TURBO_FORCE: false
2026-12-23T16:36:12.2072627Z   CHECKS: success
2026-12-23T16:36:12.2073510Z   SHARDS: failure
2026-12-23T16:36:12.2074398Z   WINDOWS: success
2026-12-23T16:36:12.2075290Z   CELLD: success
2026-12-23T16:36:12.2076174Z   CELLD_NEEDED: true
2026-12-23T16:36:12.2077098Z   MTLS_WASM: skipped
2026-12-23T16:36:12.2078028Z   MTLS_WASM_NEEDED: false
2026-12-23T16:36:12.2079144Z   WOOCOMMERCE: skipped
2026-12-23T16:36:12.2080126Z   WOOCOMMERCE_NEEDED: false
2026-12-23T16:36:12.2081130Z   PLUGIN_HOOKS: skipped
2026-12-23T16:36:12.2082101Z   PLUGIN_HOOKS_NEEDED: false
2026-12-23T16:36:12.2083117Z   COLD_APP_BUILD: skipped
2026-12-23T16:36:12.2084121Z   COLD_APP_BUILD_NEEDED: false
2026-12-23T16:36:12.2085135Z ##[endgroup]
2026-12-23T16:36:12.2157605Z checks: success, test shards: failure, windows cli: success, celld: success (needed: true), mtls wasm: skipped (needed: false), woocommerce live: skipped (needed: false), plugin hooks: skipped (needed: false), cold app build: skipped (needed: false)
2026-12-23T16:36:12.2171483Z ##[error]Process completed with exit code 1.
2026-12-23T16:36:12.2276419Z Cleaning up orphan processes
```

Use the included log tail and failure URL first; fetch full CI logs only if you need additional context. Fix the issues and push again.
PR: https://github.com/substrat-run/substrat/pull/5046