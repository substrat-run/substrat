---
status: proposed
layer: plan
description: "A second MCP rendering of an app's operations for clients that choke on hundreds of tools: `search` and `execute`, read-only, plus writes a deployment opts into. Places it per app in vertical-host beside `/api/mcp`, runs `execute` in a Worker Loader isolate whose only door is a binding back into the same scope stub, and names three things the issue assumed that the platform does not have yet: a team-level endpoint across apps, a read-only invocation in the kernel, and the MCP client's id on the resolved subject. Design for #3705; seven owner questions are open."
---

# RFC: MCP code mode — `search` and `execute` over an app's operations

**Status:** proposed · **Issue:** #3705 · **Depends on:**
[vertical-host's MCP mount](../../packages/vertical-host/src/mcp.ts) (#112, #3360, #1824),
[dependent-people.md](dependent-people.md) (calls as the signed-in person),
[observability.md](../architecture/observability.md) (the request record, #1746).

Built so far: the `search` half of step 2 (§10), opt-in and without the platform's registration
of its resource, and step 3's client policy as a ceiling on that `search`. Everything else is not
built. This document is the "design doc first" step #3705 asks for. The
issue was written against a picture of the platform that differs from the code in four
places, and §2 sets them right before anything is proposed.

---

## 1. The problem

A large app routes many operations: ticket0 routes 59, and an app modelled as several modules
reaches several hundred. `/api/mcp` makes every routed operation a tool (#112). Two kinds of
client break at that size:

- Clients that choose a tool by semantic match once the list is long (Microsoft 365 Copilot
  declarative agents, by their own documentation). They pick the wrong one more often.
- Every client pays the whole list in context on every turn, and has to pass every
  intermediate result through the model to join two reads.

`tools/list` already hides tools whose leading key the caller does not hold (#3360). That is
dramatic for a narrow person and marginal for an admin, who is the persona most likely to
connect a client. The mount's own header says so: filtering does not solve tool count.

Code mode solves it: the client sees `search` (find operations) and `execute` (run a short
script that calls them), and one round trip can filter, join and aggregate.

## 2. What the issue assumed, set against the code

| The issue says | The code has | Consequence |
|---|---|---|
| A "master node" composes every app of a deployment and serves `/mcp` | No such node. Each app's own worker mounts `/api/mcp` through `mountOperations` (`@substrat-run/vertical-host`). The router only dispatches a hostname to one app. "Master" in Substrat means the app that owns a tenant's people (K-63), not an aggregator. | v1 is **per app** (§3). Across apps is a separate step with its own prerequisites (§9). |
| Tools come from "spec views" | Tools come from the operation declarations: `http` makes a tool, `mcp: false` opts out, `summary`/`mcp.description` is the text, `input` the schema (`mcpToolsOf`). | `search` indexes the same `McpTool[]` the mount already derives. Nothing new is declared. |
| Read/write classification exists | It exists as a hint: `readOnlyHint` is `http.method === 'GET'`, `destructiveHint` is `DELETE`. Nothing in the kernel stops a `GET` operation from writing, emitting or granting. | "Read-only, enforced server-side" needs a kernel read-only invocation (§5.3). Until then the guarantee is only as good as each `GET` declaration. |
| Scopes as a ceiling | Built for delegated tokens (#1824, #3178): the mount refuses a tool outside the delegated scope, and the kernel holds every later check to it through `getScope(…, { delegation })`. | The client policy (§6) is a second ceiling of the same shape, intersected into the same option. |
| Policy per `client_id` | The verifier admits an MCP token by its `aud` and does not keep `azp`. `AuthSubject` carries `sub`, `email`, `name`, `delegation`, `sid`, but not the client. | `AuthSubject` gains `client` (§6). Additive. |
| Audit "in Tock" | Tock is a demo app that turns delivered files into counts. The platform's record of a call is the request record (#1746): one Workers Logs line per invocation, read by the dashboard's Logs view. A mutation's event carries its `operation` in the outbox. | Audit is the request record, with an execution id linking the calls (§7). **Q7** asks what "Tock" meant. |
| `CodeSandbox` interface in the kernel | The kernel owns no HTTP and no MCP. The MCP mount, its guards and its options live in vertical-host. | The interface lives in vertical-host. The Cloudflare implementation goes in adapter-cloudflare, and the node host offers none (§5.4). |

## 3. Placement: per app, beside `/api/mcp`

`mountOperations` mounts a second endpoint, **`/api/mcp/code`**, when the vertical passes a
sandbox (§5.4). `/api/mcp` is unchanged: same path, same tools, same behaviour.

The new endpoint reuses everything the first has: `resolveStub`, the bearer verification, the
audience check, `mcpScopeOptions`, the invocation record middleware, the error split
(authentication is HTTP 401, authorization is an in-band `isError`).

**The resource identifier is the open part** (**Q1**). A token's `aud` must equal the endpoint's
resource identifier, and the dashboard registers exactly one resource per hostname at the team
auth-server (`mcpResourcesFor`, `https://<host>/api/mcp`). Two choices:

- **(a) A resource of its own, `https://<host>/api/mcp/code`.** The dashboard registers both,
  the endpoint serves its own RFC 9728 document, and a token for one endpoint is refused at
  the other. The cost is one more registered resource per hostname and a re-registration of
  every live app.
- **(b) The code endpoint answers as `/api/mcp`'s resource.** No registration change. It
  departs from RFC 9728, where the resource names the URL the client reached, and some
  clients check that.

Recommendation: **(a)**. A client validates what it reached, and the registration code already
takes a list.

## 4. `search`

- **Input:** `query` (free text), `limit` (default 10, max 25). No `app` filter in v1: one
  endpoint is one app (§3).
- **Output, per match:** `name` (the tool name, `ticket0_get-desk`, stable because the operation
  name is), `summary`, `kind` (`read` or `write`), and a TypeScript signature for input and
  output, rendered from the JSON Schema the mount already derives. Paged reads show the `Page<…>`
  wrapper and the `cursor`/`limit` fields.
- **Filter:** exactly `visibleTools` — the delegation ceiling, the client ceiling (§6), and the
  caller's held keys. A caller never learns an operation exists that it could not call. Writes
  appear only when the deployment opted them in (§5.5).
- **Index:** built once per isolate from `mcpToolsOf`, on first use. Keyword ranking over name
  tokens, summary and description, with field names as a weaker signal. A `ToolIndex` interface
  keeps the ranking swappable for embeddings later.
- `readOnlyHint: true`.

## 5. `execute`

### 5.1 The call

- **Input:** `code`, the body of an async function. Inside it, `api` is a client with one method
  per operation the caller may read: `await api.ticket0.listTickets({ status: 'open' })`.
- **Output:** `{ result, logs, calls, truncated? }` as one compact JSON text block, as `toolResult`
  answers today.
- `readOnlyHint: true`.

### 5.2 The sandbox never holds the token

The host builds the sandbox with no network (`globalOutbound: null`) and one binding, `API`, a
`WorkerEntrypoint` the vertical's worker exports. Its props name the execution id. Every
`api.x.y(args)` in the sandbox is an RPC to `API.call(tool, args)`, which:

1. looks `tool` up in the **read set** the request computed (the same filter as `search`, reads
   only) and refuses anything else, so a name built by reflection or string concatenation
   reaches nothing;
2. applies the per-execution call limit;
3. calls `stub.invoke(operation, input)` on **the stub `resolveStub` returned for this
   request**, the person and the delegation included. The kernel runs every check exactly as it
   does for `tools/call`.

The generated `api` object in the sandbox is a convenience. The enforcement is step 1, in the
host, which is why inspecting the code is never needed.

The open engineering question is how the binding reaches the request's stub. An RPC entrypoint
gets `ctx.props`, not the Hono context. The proposal: the request parks its stub and read set in
an isolate-local map keyed by the execution id, passes only the id as the prop, and removes the
entry when the execution ends. The sandbox cannot forge an id it was not given, and the entry is
gone when the call returns.

### 5.3 Read-only is a kernel property, not a hint

Step 1 refuses writes by declared method. A `GET` operation that writes would still write.
Today the declaration is the only guard, and every app's `GET`s would have to be audited by
hand for that to be acceptable.

The proposal is a kernel invocation option, `invoke(op, input, { readOnly: true })`, honoured by
both adapters: the invocation refuses any `ctx.sql` write, `ctx.emit`, `ctx.grant`/`ctx.revoke`,
`ctx.link`, platform intent and archive or trash move, and rolls back. SQLite can enforce the SQL
half itself (`PRAGMA query_only`, or a statement's `readonly` flag, which the sqlite adapter
already reads for its read-only console). That is a kernel surface change and wants a K-record
(**Q2**: ship v1 on the declared method alone, or wait for the kernel option).

### 5.4 The sandbox interface

```ts
// @substrat-run/vertical-host
export interface CodeSandbox {
  run(input: {
    code: string;
    clientSource: string;          // the generated `api` shim
    executionId: string;
    timeoutMs: number;
  }): Promise<{ result: unknown; logs: string[] } | { error: string; logs: string[] }>;
}
```

- **Cloudflare:** `workerLoaderSandbox(env.LOADER, ctx.exports.SubstratCodeApi)` in
  adapter-cloudflare, on `LOADER.load(...)` with `globalOutbound: null` and `env: { API }`. A fresh
  isolate per execution, so nothing outlives one call.
- **Node (self-host, `substrat serve`):** none. `/api/mcp/code` is not mounted without a sandbox,
  and the docs say so. `node:vm` is not a security boundary, and a fallback that looks like one is
  worse than an honest absence. A container-backed implementation can be added behind the same
  interface later.

**Unverified, and the first spike (Q3):** whether a script in the Workers for Platforms dispatch
namespace may declare a `worker_loaders` binding, and whether the uploader can add it. The control
plane's own `MIGRATION_LOADER` is not configured yet because the platform account did not have
Worker Loader (`apps/control-plane/src/worker.ts`). If a dispatched script cannot hold one, the
sandbox moves to a platform worker the app calls, and §5.2's binding becomes a signed call back.
That is a materially different design, so this is settled before any code.

### 5.5 Limits

Per deployment, with defaults: wall clock 10 s, 50 calls per execution, 256 KB of result. Past the
result limit the answer is cut, `truncated: true` is set, and the text tells the model to page or
aggregate inside the script. Each limit is a host option so a test injects small values (repo rule:
no real waits for platform constants).

### 5.6 Opt-in writes

On `/api/mcp/code`, a write operation is a tool only if the deployment lists it
(`mcp.code.writes: ['ticket0/resolve', …]`, delivered config, not code). Default: none.
Those tools carry no `readOnlyHint`, carry `destructiveHint` when the method is `DELETE` or the
config says so, and are never reachable from `execute`.

For a confirmation dialog to be readable, a write may declare `mcp.confirm`, a template over its
input (`"Resolve ticket {ticketId} with: {resolution}"`), rendered into the tool description.
The server cannot render the dialog itself, and a template that names ids is no better than the
ids, so this is the app's to write well. MCP Apps confirmation cards are out of scope (#3705).

## 6. Client policy

Effective permission = what the person holds ∩ the delegated scope (if any) ∩ the client's policy.

- `AuthSubject` gains `client?: string`, the token's `azp` (or `client_id`) when the verifier
  admitted it as an MCP access token. Additive.
- A policy is per deployment, keyed by client id: `{ read: 'all' | string[], write: string[] }` over
  permission keys or operation names. A client with no policy gets the default (**Q4**: all reads,
  no writes, or nothing until listed).
- The mount intersects it into the ceiling it already holds, and hands the result to the kernel
  through the same `delegation` option, so a second `ctx.check` inside an operation is held to it
  too.

**Q5:** a dynamically registered client gets a fresh id at each registration, so a policy keyed on
it covers one install of one client. Either policies key on something stable the auth-server
records (a software statement, a client name it vouches for), or DCR clients share one default.
This decides whether the policy is useful for anything but pre-registered clients.

## 7. Audit

- Each `execute` writes one request record (#1746) with the execution id, person, client, delegation
  actor, the code's SHA-256, duration, call count and outcome. The code itself is not logged by
  default: it may carry what the model read (**Q6**).
- Each call `API.call` makes writes its own invocation line carrying the execution id, so the
  dashboard's Logs view can show which operations ran with which inputs' shape, not only that
  `execute` ran.
- A write tool's mutation also lands in the outbox with its `operation`, as every mutation already
  does, so `readHistory` shows it.

## 8. Tests

On vertical-host with the sqlite host, plus one workerd suite for the sandbox:

- A person without access to a scope sees none of its operations in `search` and cannot read it
  through `execute` (refused at `resolveStub`, as today).
- A write is unreachable from `execute` by name, by computed name and through `Reflect`/`Proxy` on
  `api`: the host refuses at `API.call`.
- With §5.3: a `GET` operation that writes is rolled back and refused under `execute`.
- Client policy ∩ delegation ∩ held keys, one table-driven test.
- Timeout, call limit and result size, each with injected small limits.
- The request record carries the execution id, and each call's line carries it too.
- `tools/list` on `/api/mcp/code` shows `search` and `execute` with `readOnlyHint: true`, and opted-in
  writes without it.
- `/api/mcp`'s suite is untouched and stays green.

## 9. Across apps (not v1)

One endpoint for every app of a team needs three things that do not exist:

1. **A resource for the team**, registered at the team auth-server, and somewhere to serve it. The
   router dispatches a hostname to one app, and no worker composes several.
2. **A call to each app as the person.** Today an app can call its plugin as the person with an
   exchanged token (#3161), and nothing else. Target architecture §3 lists "a call as the signed-in
   person, in both directions" as `partly`.
3. **One index over several apps' operations**, each filtered by that app's own checks.

So v1 ships per app, and a team endpoint follows the person-call work rather than inventing a
second path to every app.

## 10. Plan

Each step ships and reverts on its own.

1. **Spike (Q3).** A dispatched script holding `worker_loaders`, `globalOutbound: null`, and a
   `ctx.exports` RPC binding. Findings to `spikes/`, code not kept.
2. **`search`** on `/api/mcp/code`, the resource of §3, and the dashboard registering it. Usable with
   nothing else, since `search` + the existing `/api/mcp` tools already shrinks the list a client
   reasons over.
   *Partly built:* `mountOperations(…, { mcp: { code: {} } })` mounts `/api/mcp/code` with `search`
   over the app's reads (`packages/vertical-host/src/mcp-search.ts`), as its own resource per (a),
   off unless asked for. Two things differ from §4 or are still open. When a stub cannot say what
   its person holds, `search` shows only keyless operations and fails closed, where `tools/list`
   shows everything. And the dashboard does not register the resource yet (Q1 is open), so a
   hosted client cannot get a token for it.
3. **`AuthSubject.client`** and the client policy ceiling.
   *Built for `search`:* the bearer verifier reports `client` (the authorized party of a token for
   an MCP resource of the app, or a delegation's actor), `mcpScopeOptions` hands it to the mount,
   and `mcp.code.clientPolicy` (a value, or a function of the request for delivered configuration)
   holds `search` to `{ read: 'all' | keys and operation names }` per client before anything is
   ranked. It fails closed when a bearer names a client nobody handed over, or the policy cannot
   be read. Two things are provisional or missing. Q4 is answered as recommended, all reads for an
   unlisted client, with `unlisted` to override it per deployment. And the kernel half, handing the
   intersected ceiling to `getScope` as a delegation, waits for `execute`, since nothing on this
   endpoint invokes an operation yet. Q5 is still open, so a policy keys on the client id as minted.
4. **The kernel's read-only invocation** (K-record), both adapters, contract suite.
5. **`execute`** on Cloudflare, with the limits and the audit lines.
6. **Opt-in writes** and `mcp.confirm`.
7. **Docs:** connecting Claude and an M365 Copilot declarative agent (Agents Toolkit → Start with an
   MCP server).

A changeset per published package each step touches (`vertical-host`, `vertical-auth`, `kernel`,
`adapter-*`, `contracts`).

## 11. Open questions for the owner

| # | Question | Recommendation |
|---|---|---|
| Q1 | `/api/mcp/code` as its own resource, or answering as `/api/mcp`'s? | Its own resource |
| Q2 | Ship `execute` on the declared method alone, or only after the kernel read-only invocation? | After the kernel option |
| Q3 | If a dispatched script cannot hold Worker Loader, is a platform-side sandbox worker acceptable? | Decide after the spike |
| Q4 | Default policy for a client with none: all reads, or nothing until listed? | All reads, no writes |
| Q5 | What does a client policy key on, given DCR mints a new id per registration? | Something the auth-server vouches for |
| Q6 | Log the executed code, or only its hash? | Hash only, code behind a per-deployment switch |
| Q7 | What did "Audit (Tock)" mean in #3705? | — |
