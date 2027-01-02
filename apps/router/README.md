# `@substrat-run/router`

The environment-wide router (K-26/K-27; [control-plane.md §4.7](../../docs/architecture/control-plane.md)).

One worker in front of every vertical. It resolves `hostname → (tenant, scope,
vertical, surface)` against the shared control plane's directory and forwards over a
service binding, asserting the resolved node in `x-substrat-*` headers.

Before this, a provisioned scope had no URL — the console faked it with a
`VITE_PORTAL_BASE` env var.

## Why one router

**Not one per vertical.** Cert and DNS lifecycle in one place means a new vertical
gets custom domains for free instead of repeating the Cloudflare for SaaS dance.

**Not one per jurisdiction** — the router specifically. It is stateless and holds
nothing regional, so a per-region router would duplicate the cert and DNS lifecycle and
buy nothing.

**Verticals are different, and they DO deploy per jurisdiction** (K-30). Bindings are
per-deployment, so `substrat-fsm-eu` holds an EU D1 and opens EU-jurisdiction Durable
Objects: a worker that *cannot* reach US storage beats one that chooses not to — the
same reasoning as this worker having no `SCOPE` binding. `verticalFor` therefore keys on
`(slug, region)`.

TLS termination is pinned by a wildcard Regional Hostnames config per jurisdiction
(`*.eu.substrat.run`), not by anything the router does — termination happens before this
code runs. The `region` on a binding is there so the router can detect a contradiction
between the edge configuration and the directory and refuse the request.

**This does not erode D-30.** That decision rejects bundling verticals into one DO
class, which would force lockstep engine upgrades across verticals owned by different
companies. A router forwards; deployments stay separate.

## The trust boundary

The vertical trusts the `x-substrat-*` headers absolutely — they name the tenant whose
data it will serve. Two things keep that safe, and both are required:

1. **Vertical workers have no public route.** `workers_dev: false`, no route, reachable
   only by service binding from here.
2. **The router's signature.** Every request into the dispatch namespace carries a wire envelope
   (K-58) signed with `WIRE_ROUTER_KEY`, naming the script it is for, the tenant and the scope. The
   platform entry in front of the vertical verifies it with the router's public key, writes the
   `x-substrat-*` headers itself, and hands the vertical's own check (`readRoutedNode` in
   `@substrat-run/vertical-host`) a value only that script holds. The router holds no shared secret.

Both halves fail closed: this router answers 500 to every request until `WIRE_ROUTER_KEY` is set and
refuses what it cannot sign, and a vertical with no value of its own refuses any asserted
node (400) rather than trusting unsigned headers — `ALLOW_DEV_NODE` is the only opt-out,
for the un-routed local instance it already names.

(2) exists because (1) is a deployment fact and `workers.dev` is on by default — one
forgotten toggle makes (1) false with nothing in the code noticing, and the consequence
is a cross-tenant read. The router also **strips every inbound `x-substrat-*` header**
before setting its own, by prefix rather than by name.

## Deploying

```sh
node scripts/secrets.mjs push --env prod --only router   # WIRE_ROUTER_KEY: secrets/wire-keys.md
pnpm --filter @substrat-run/router cf:deploy
```

Then bind a hostname and make it active — until then the router answers 404, because a
name it does not know is a name it will not serve:

```ts
await host.admin.bindHostname(actor, {
  hostname: 'acme.example.com',
  tenantId, scopeId, surface: 'app', region: null, canonical: true,
});
await host.admin.setHostnameStatus(actor, 'acme.example.com', 'active');
```

Hostname *provisioning* — the custom-hostnames API, DNS validation, cert issuance —
is not built yet, so `active` is set by hand. A wildcard under a domain we control is
enough until it is.

## Running on celld

After `pnpm install` and `pnpm build` at the repository root, run
`pnpm exec celld dev wrangler.celld.jsonc` from `apps/router` with celld on PATH.
This puts esbuild on PATH too. The default listener is `http://127.0.0.1:9876`.

The `substrat-region` fleet serves the router and an `AppSupervisor` Durable Object
per team and app. It starts with empty KV and no directory fallback. An unpublished
hostname returns 404. Local KV and facet SQLite data persist under `.celld/`.
Rate counters live in memory and reset on eviction.

## Running on workerd (#4643)

`region-workerd/region.test.ts` starts the region bundle on one `workerd serve` instance, over the config
`tools/local-env/capnp.mjs` writes: the supervisor and the directory object as SQLite-backed Durable Objects, Worker
Loader for the apps, no KV. Without a `ROUTES` binding the region is a workerd one:

- The directory snapshot is kept in `DirectoryPublisher`'s own storage and every reader asks that object, so a
  publish, a rollback or a withdrawal is seen by the very next request. A KV read in a cluster can be a minute old.
- Releases are embedded in the bundle (`__REGION_RELEASES__`), as the celld build does; there is no `RELEASES`.
- `REGION_PLATFORM_SECRET` comes from the instance's own environment: a file only the service user can read
  (`workerd serve --env-file`, or `EnvironmentFile=` in the unit), mode 0600, never the command line, never the bucket
  (a KV value in a cluster is stored in the bucket), never a log line. Turn core dumps off for the unit
  (`LimitCORE=0`), since a dump holds the environment.
- Bundle first, previous release kept: a directory naming a release the bundle does not hold gets `503` with
  `Retry-After` before the working facet is touched. The facet and its calls in flight are kept, but new requests get
  the 503 until the bundle holds the release, so in a rollout publish a release to a region only after every node has
  the bundle. The directory's owner not answering gives the same `503` for a request and for the health probe.
- Two nodes: `pnpm --filter @substrat-run/router test:region-cluster` (opt-in, in no CI gate, needs the pinned local MinIO
  of `tools/local-env`) runs the bundle on two nodes in cluster mode. On one Mac: a publish through one node is seen by
  the other's next request, both count into one app database, a planned stop of either node under a steady stream loses no
  acknowledged write (longest gap 0.2–0.8 s), and kill -9 is survived after the ~20 s lease gap. The same proof has an app reach a declared public host through the
  region's egress (a real call, so it needs this machine's internet), and a declared, allowed name whose public DNS answer is
  loopback, link-local or a private address is refused at connect.
  With `REGION_CLUSTER_POLICIES=1` the nodes run as a bucket user holding only the node policy (`bucketPolicies` in
  `tools/local-env/cluster.mjs`: everything under `<prefix>/v1/`, but `deploy/` read and list only), `workerd deploy` runs as a second
  user holding only `<prefix>/v1/deploy/`, and the same proof adds an alarm that fires on the other node after a stop, a publish and a restart
  onto it, and the refusals (a node writing or deleting under `deploy/`, the publisher reading `nodes/`, `do/` or `alarms/`); the store's own
  audit of every call it refused is read, and only those checks appear in it. An app running as a facet can not set an alarm
  (workerd: "Facets currently cannot set alarms"), so the alarm is set by a probe object of the proof's own entry.
  All nodes of a region use one bucket user, so a node can read and change any app data in its cluster: a known limit, since a user per node would need workerd to partition its keys, which it does not.
- Not built there: the operator-staged adoption row (it lived in KV). App egress is the `REGION_EGRESS` rule below.

A release is a rolling restart, one instance at a time: wait for its `/ready` on the cluster port, and keep calls
shorter than the stop timeout.

## App egress (`REGION_EGRESS`)

An app's facet has no outbound unless the region turns it on. With `REGION_EGRESS=on` its outbound is the `RegionEgress`
entrypoint, which needs three things from the region's own config, and starts nothing without any of them:

- `EGRESS_NET`: a named network service the entrypoint alone is bound to. It allows public addresses only and denies the
  region's nodes' addresses (a node's public address is public to workerd) and the forms of `public` that carry an
  IPv4 address or are not a host (NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`, 6to4 `2002::/16`, Teredo `2001::/32`,
  `::/96`, SIIT `::ffff:0:0:0/96`, and `198.18.0.0/15`). `tools/local-env/capnp.mjs` writes it that way and refuses any `allow` but `public`; a
  node does not run NAT64 or DNS64, and if the region's network translates through its own NAT64 prefix, deny that prefix too. The supervisor's own network is not it.
  The region node's config (`scripts/region-node-config.mjs`) is the same bytes for every region: its network imports its
  deny list from `node-deny.capnp` beside it. The control plane makes that file with contracts' `nodeDenyFile(count, list)`
  (the fixed forms, every private and reserved range, each node's address as a /32 or /128) together with the two values
  `REGION_CLUSTER_ADDRESSES` and `REGION_NODE_COUNT`, from the one list, so the deny and the probe cannot differ; it refuses
  a list that is not IP addresses or has fewer distinct public ones than the nodes. The node is delivered the three together,
  checks the file's digest and writes the bytes as they are. Without the file, or with one that does not parse, workerd does
  not start. **Egress stays closed on the bundle alone**: until the node has the addresses and the file,
  and workerd has been restarted on it (the file is read at start, so a replaced or added node means a new delivery to
  every node, one at a time, each restarted), the node answers `incomplete` and an app has no way out.
- `REGION_CLUSTER_ADDRESSES`: every node's private and public address, this node's own included, comma-separated, with at least `REGION_NODE_COUNT` distinct entries (the number of nodes of the region). Absent, malformed or short, the egress stays closed: there is no `none`. Before
  the first call the entrypoint asks `EGRESS_NET` for seventeen private, loopback, link-local, mapped and translated addresses and for each of
  these, on a port nothing listens on, and requires the runtime's own refusal every time; anything else closes the whole egress
  with one log line.
- `REGION_EGRESS_HOSTS`: the hosts the region lets any app reach. An app also has to declare a host to reach it. An empty
  list, or one entry that is not a plain host name, closes everything.

Calls are https on port 443 to a declared, listed host, with the URL's own Host; redirects come back to the app and
each hop is a new call; a WebSocket is refused in words.

### Managed regional directory

Set `REGION_ID` to the registered fleet ID and provide `REGION_PLATFORM_SECRET`
through the environment (a local `.dev.vars` for development). Use a distinct
random secret of at least 32 characters per region. Its counterpart in the
control plane is entered once in Fleet → Regions or supplied by a legacy binding.
Route `control.<base-domain>` to this router. A partial configuration fails closed.

The control plane pushes a complete encrypted snapshot every three minutes to
`PUT /internal/region-directory`. The celld-only `DirectoryPublisher` serializes
replacement of a single regional KV value. An older or duplicate snapshot
cannot replace a newer one. The router reads this local snapshot on each
request, bypasses the Cloudflare route cache and ignores manual entries.
A missing or 45-minute-old snapshot serves no apps. The encrypted publication
limit is 1 MiB per region. Larger fleets need a different publication strategy.

The health answer also says what the region's build runs (`build`: a list of names, the
version, the node count and, for a node that runs less than another, its name and version).
Each node writes its own record into one cluster-wide object (`RegionBuilds`, bound as
`BUILDS`) the first time it is asked anything, keyed by `REGION_NODE_ID`, and the answer is
what every node runs. A node with no `REGION_NODE_ID`, or that cannot reach the object, says
it runs nothing, as does a region that sends no `build`. The answering node keeps the result
for a minute. A record left by a node that was removed restricts until it is forgotten
(`RegionBuilds.forget`), and the console names the node that holds a region back.

An entry combines the resolved hostname policy and the scope's running version
ID. That ID is the immutable release key alongside the app slug in `RELEASES`.
The tenant ID is the stable team key. Publication does not install code or
transfer existing SQLite data. Configure a fresh fleet with the release modules
in place before enabling traffic.

### Build a regional deployment

A celld fleet has one active worker. Build all required `AppFacet` modules,
including versions still referenced during rollout. For auth-server, run
`node scripts/build-region-apps.mjs` after the workspace build.
Place a plan like this in `.celld/plan.json` relative to `apps/router`.

```json
{
  "regionId": "eu-west",
  "previous": null,
  "releases": [
    { "app": "auth-server", "release": "issuer-version-id", "path": "releases/auth-server.txt" },
    { "app": "meridian", "release": "app-version-id", "path": "releases/meridian.txt" }
  ]
}
```

Use the directory's actual vertical slugs and running version IDs. Set
`previous` to the 16-character version in the fleet pointer, or `null` only
for the initial deployment. Paths are relative to the plan. On the trusted
build machine, run the following with a dedicated Ed25519 private key in PEM
format outside the workspace.

```sh
node scripts/build-region-deploy.mjs .celld/plan.json "$SIGNING_KEY_PATH" .celld/fleet.json
```

The output contains the router, releases and signed manifest. Treat it as
private code. Upload it through the [staff console](../control-plane/README.md#deploy-a-signed-regional-build).
The 20 MiB limit applies to the complete JSON file. Signed fleets load only
embedded releases and never fall back to manual release KV. Building and
publishing do not change placement, provision app data or switch DNS.

### Manual local directory

Leave both settings unset. Publish these entries in order, using compact JSON arrays for the composite keys.

1. In `RELEASES`, store one bundled ES module as text at `["todo","r1"]` (app slug,
   immutable release ID). It must export a Durable Object class named `AppFacet`
   with a `fetch(request)` method. Never replace code under the same release ID.
2. In `ROUTES`, set `install/["<tenant>","todo","<scope>"]` to
   `{"team":"demo","deploymentRef":"<deployment-ref>","release":"r1"}`. Update
   this same key when the scope changes refs. Keep the team stable across upgrades.
3. In `ROUTES`, publish the usual `RouteEntry` at `routeKvKey(hostname)` with that
   tenant, slug and dispatch ref. A serving route also needs its serving policy.

The router strips client assertions and sends the resolved identity directly to
the private supervisor. No shared router secret reaches the facet. The loader
caches code per team, app, tenant and release with an empty environment and
`globalOutbound: null`. Each tenant and scope has its own SQLite facet. Changing
the installation's release restarts its facet on the next request while retaining
the database. A switch during a call returns 503 so the caller can retry.

### Auth-server and Meridian releases

The Meridian demo is removed from the repo, so `scripts/build-region-apps.mjs`
builds auth-server only and no demo has a region build yet. The router's
`meridian` handling below stays until any regional install of it is retired.

From `apps/router`, run `node scripts/build-region-apps.mjs` after the workspace
build. Publish the contents of `.celld/releases/auth-server.txt` as a release KV
value using the app slug and a fresh release ID. Only the region issuer build selects Better Auth's
portable scrypt implementation (#4648).

Each installed issuer runs the existing auth-server routes with its own
`AuthServerDO` and signing secret. Meridian runs its generated HTTP entry with
its scope and identity directory in the same installation's SQLite facet.
It needs provisioned scope data and sign-in configuration. Publishing a bundle
does not provision an installation or supply a sweeper.

For managed fleets, publish the active primary hostnames of both installations
in the same tenant before configuring sign-in. Use the existing dashboard
configuration flow to deliver `substrat:auth` to Meridian and
`substrat:resources:<scope-id>` to auth-server. The control plane sends
`POST /internal/configure` to the regional control host with a separate
encryption key derived from the region platform secret. The router accepts
messages for 30 seconds, matches the tenant, app and scope against its local
directory and rejects replayed or older deliveries per scope. Retry a conflict
through the dashboard with a fresh delivery of the current settings.

Meridian's regional build can reach only its tenant's published auth-server
through a private binding for discovery, token exchange, user info and JWKS.
Browser navigation uses the public HTTPS hostnames. General outbound access
remains disabled and neither facet receives the region platform secret.

For a local check, run `node scripts/build-region-apps.mjs --smoke`, then
`pnpm exec celld dev .celld/smoke`. In another terminal run
`curl -fsS -X POST http://127.0.0.1:9876/smoke`. This separate test entry loads
the issuer bundle into disposable local KV, sets up and signs in to one issuer,
and checks that a second team still needs setup. Never deploy the smoke entry.

## Adding a vertical

One service binding in `wrangler.jsonc`, named `VERTICAL_<SLUG>` with dashes as
underscores (`bike-shop` → `VERTICAL_BIKE_SHOP`).

That static map is the milestone-one shape and does not pretend to be what replaces it:
customer-pushed verticals need a Workers-for-Platforms dispatch namespace (#31 blocker
1), which changes the lookup in `verticalFor` and nothing else.

## Not here

**Caching.** Resolution is one directory read per request, uncached. K-26 defers cache
invalidation to open question 5 rather than answering it twice — a cached route that
keeps serving a suspended tenant blunts suspension, which §7 calls a live weapon.

**Suspension.** `getScope` owns it, inside the vertical. A second enforcement point is
a second thing that can disagree with the first.

**Scope access.** The router has no `SCOPE` binding and cannot open a scope DO. It
finds the door; it never opens it.
