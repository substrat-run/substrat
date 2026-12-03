---
"@substrat-run/kernel": minor
---

`localContainerPasses` takes a `fetch` per job: a job's own `fetch` is what its passes reach for every
host but the door, and the launcher's `fetch` stays the fallback for the jobs that name none. A job
with a public read can now be run locally beside one without, as each runs hosted. A pass that reaches
outside its door with no `fetch` to use is refused with its job's name. The job entry's type is
exported as `LocalContainerPassJob`.
