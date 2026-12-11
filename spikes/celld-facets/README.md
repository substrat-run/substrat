# Scopes as facets on celld: the spike

Evidence for Track B of [broker-and-tenant-isolation.md](../../docs/rfc/broker-and-tenant-isolation.md)
(§6, scopes as facets loaded per (release, tenant, app)), run on [celld](https://github.com/denoland/celld)
rather than Cloudflare. celld is Deno's self-hosted Durable Objects runtime. It deploys the same
`wrangler.json`, and it marks both Durable Object Facets and the Worker Loader as supported. Only the
findings are kept here. The experiment code is not: it ran from commit `b219e9680` of this directory's PR,
whose commits hold it, and **What was run** below says what it did.

## The answer

**Yes, on the JavaScript level, and with three limits that decide whether it can carry tenants.** An
isolate id per (release, tenant, app) keeps two tenants' heaps apart. An id per release does not, and
the control run shows the probe catches the difference. The real kernel `ScopeDO` runs unchanged as a
facet with no network and an empty env apart from one control-plane capability. A vertical's seed,
login, writes, paged reads and permission refusals all go through it.

The three limits:

1. **255 loaded workers per script generation, for all tenants together.** A node holds at most ~255
   tenants' facets of one app at a time, and the 256th tenant is refused, not queued. Released stubs
   did not return their slots within four minutes, so a supervisor has to `dispose()` and evict itself.
2. **celld makes no claim about V8 escape safety.** A loaded worker runs in the loader's own process.
   This spike shows that tenants cannot reach each other through JavaScript. It does not show that a
   hostile tenant is contained, and celld points to containers for a kernel boundary.
3. **celld's own `_litestream_*` tables break the adapter's `sqlite_master` walks.** They are listed
   like `_cf_*` and refused like `_cf_*` (checked from an ordinary Durable Object), and the adapter
  skips only `_cf_*`. Filed as
   [#3499](https://github.com/substrat-run/substrat/issues/3499).

## What was run

celld 0.6.3 (`aarch64-apple-darwin`, release attestation verified), one node under `celld dev` with its
local object store, on 2026-11-28. Two projects, both outside the workspace.

**A probe.** A supervisor Durable Object per (tenant, scope) loads a small probe class through the
Worker Loader and starts it as a facet named `scope`, with `env: {}` and `globalOutbound` set to a gate
entrypoint, to `null`, or left unset. The isolate id is either `rel1` (per release) or
`rel1:<tenant>:app` (per release, tenant and app). Each probe operation reports one fact: a token drawn
at module scope, a call counter, whether a marker written to `globalThis`, `Object.prototype` or
`Array.prototype` by another call is visible, its tables, an `ATTACH`, a `fetch`, a `setAlarm`, a CPU
loop counted in iterations (celld's `Date.now()` does not advance during JavaScript execution, so a
loop timed by it never ends), and a loop loading N distinct worker ids.

**The kernel.** A copy of `examples/external-vertical` (since removed; the scaffold check covers what it proved) at
`@substrat-run/adapter-cloudflare` 0.113.0, the version that example installs from npm. Its `ScopeDO`
(kernel, `engine-workorder` and its notes module) was bundled by esbuild into one 1.3 MB Text module
whose only import is `cloudflare:workers`. The `SCOPE` binding pointed at a supervisor instead, which:

- loads that module under the isolate id `rel1:<tenant>:external-vertical`, with `globalOutbound: null`;
- hands the facet one capability, a `WorkerEntrypoint` answering the three control-plane reads the
  kernel's checker makes (`tenantTuples`, `getRole`, `listEntitlements`), which the facet wraps in the
  namespace shape `controlPlaneReader` expects;
- declares one forwarder per `ScopeDO` RPC method (72 in 0.113) that calls the same method on the facet.

The example's routes were then driven unchanged against the dev issuer: `/seed`, `/api/me`, notes
create and list, the workorder list, and a principal holding no role.

## Results

| Question | Result |
| --- | --- |
| Do two tenants share an isolate under an id per (release, tenant, app)? | No. Different tokens; a marker written by tenant `a` to `globalThis`, `Object.prototype` and `Array.prototype` stayed invisible to tenant `b`. Two scopes of `a` shared `a`'s isolate and saw it, as designed. |
| And under an id per release (the control)? | Yes. Tenants `a`, `b` and `c` shared one token, and `a`'s marker reached `b` and `c`. The id alone decides the isolation, as §6.3 argues. |
| Is a facet's storage its own? | Yes. Each facet has its own SQLite database. The supervisor's tables do not include the facet's, and the facet's do not include the supervisor's. `ATTACH DATABASE` is refused (`not authorized`). |
| Does `globalOutbound` hold? | Yes. With the gate, every `fetch` arrived there with the calling tenant and scope in its props. With `null`, `fetch` throws. The facet's env was empty and no host global was visible. |
| Can a facet set an alarm? | No: "Facets currently cannot set alarms". The supervisor holds the schedule, as the RFC has it. |
| Is `cpuMs` enforced? | Yes. A loop under `cpuMs: 1500` ended with "Worker exceeded CPU limit of 1500 ms" after about 2 s. |
| Does one tenant's CPU loop slow another tenant? | No. Tenant `b` answered in 1–35 ms throughout a 3 s loop in `a`, with and without a limit. |
| Does it slow the same tenant's other scopes? | Yes. Scope 2 of tenant `a` waited 1.7 s behind scope 7's loop: they share one isolate, and an isolate runs one thing at a time. |
| How many isolates can one script load? | 251 in a loop, then "too many loaded workers for script … in generation 1 (limit 255)". After that a new tenant's facet was refused too. Four minutes later it still was. |
| Does the kernel run as a facet? | Yes, unchanged. Seed, sign-in, three notes written (the first call 354 ms, which is the 1.3 MB compile; then about 10 ms), paged reads with `Link: rel="next"`, an empty workorder list, and `403 permission denied: notes:read` for the principal with no role. The notes were in the facet's database, none of the kernel's tables were in the supervisor's, and the data survived a restart. |
| Does the adapter read the facet's whole database? | No. 0.113's `introspectTables` counts every table and failed with `not authorized`. That walk skips nothing, so `_cf_*` alone would refuse it; main skips `_cf_*` and would still reach `_litestream_*`, which was then checked on its own (#3499). |

## The limits, in more detail

### 255 loaded workers per script generation

celld documents a process limit of 256 live Dynamic Workers, of which one script generation may use
255. The limit is per script, not per tenant or per supervisor, so every tenant of an app on a node
draws from the same 255. An isolate id per (release, tenant, app) therefore caps a node at about 255
tenants of an app whose facets are loaded at once, minus whatever else that script loads.

Past the cap the next load throws, so a new tenant's first request fails instead of waiting. celld
keeps a loaded worker alive while a stub, a class or a running facet refers to it, and holds the rest
only weakly. In this run nothing came back within four minutes of the loop's references going out of
scope. Track B on celld would need the supervisor to call `dispose()` on idle facets and keep its own
count, with a clear answer for the request that arrives when the count is full: shed it, or evict the
least recently used tenant.

### `_litestream_*` tables

celld adds `_litestream_seq` and `_litestream_lock` to every Durable Object's database: both were
listed in a supervisor's `sqlite_master` and in a facet's. From an ordinary Durable Object, `COUNT(*)`
and `DROP TABLE` on them are refused with `not authorized` and `SELECT *` with
`access to _litestream_seq.id is prohibited`, exactly as `_cf_KV` is. The same three were not run
inside a facet. The adapter's
table walks (`introspectTables`, `tablePage`, both `dumpTableDefs`, both restore drop loops,
`directoryInventory`) skip `sqlite_*` and `_cf_*` and nothing else, so on celld they fail. #3499 has the
list and a proposed fix: one set of runtime-owned patterns, used by every walk.

### No V8 escape claim

celld's Dynamic Workers documentation: the loaded isolate "runs in the process of the loader. It is not
a second process or a virtual machine, so the boundary scopes what the code can address and makes no
claim about V8 escape safety." Everything in **Results** is a statement about what JavaScript in one
isolate can address. None of it is a statement about a tenant that exploits V8. For code a third party
writes, the boundary celld offers is a container per sandbox, which is a different design from §6.

## Also found

- **The app's own entry still runs in the script.** The example's coordinator (`CloudflareScopeHost`,
  its `registerModule` calls, the Hono routes) ran in the script's isolate, beside the supervisor. §6.4
  says that must not happen; the spike moved only the scope.
- **The kernel needed no change**, only a namespace-shaped wrapper around the control-plane capability,
  because 0.113's `ScopeDO` reads `this.env.CONTROL_PLANE` in exactly one place. Current main's scope
  also arms an alarm after commit (`scope-wake.ts`), which a facet cannot set. That has to move to the
  supervisor, which the RFC already plans.
- **Forwarding must cover every method.** Extracting `ScopeDO`'s methods by one-line signatures missed
  `invoke`, `invokeOrThrow`, `attachmentAdd`, `applyProjection` and `operationContext`, and every
  operation failed with `invoke is not a function`. A real supervisor wants the method list from the
  class, not from a text match.
- **`celld dev` reloads on any file written into the project**, including test output, which drains
  the node mid-run. Write logs elsewhere or pass `--no-watch`.

## Not tested

- More than one node, a node failure, or a cell moving between nodes with its facets.
- Memory: a tenant allocating until the process limit.
- Many scopes of one tenant under load, and the cost of one 1.3 MB compile per tenant on a cold node.
- Whether the 255 slots return after a `dispose()`, or after the host isolate retires.
- Today's `ScopeDO` from main rather than the published 0.113.
