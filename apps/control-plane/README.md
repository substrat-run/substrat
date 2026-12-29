# @substrat-run/control-plane

The **shared control-plane deployment** — the directory-side control plane
(control-plane.md §4) as one deployable Cloudflare Worker. Slice 1 of
[the first end-to-end flow](../../docs/briefs/first-flow.md).

A singleton `ControlPlaneDO` (tenant registry, scope lifecycle, entitlements,
roles, admin audit log) fronted by the audited `createControlPlaneApi` router.
This is the one deployment the whole platform shares: verticals register their
tenant/scope here, and the console reads and acts through it. Nothing
domain-shaped runs here — the module-less `ScopeDO` binding exists only because
the coordinator's `provisionScope` still instantiates one (see `src/worker.ts`;
decoupling that is slice 4).

Private, never published — it is a deployment, not a package.

## Run it

```
pnpm --filter @substrat-run/control-plane dev       # wrangler dev, no account; ALLOW_DEV_ACTOR on
pnpm --filter @substrat-run/control-plane test      # workerd test (the slice-1 DoD)
pnpm --filter @substrat-run/control-plane deploy     # needs a Workers Paid plan (DO SQLite)
```

Against `dev`, the UNSAFE `x-platform-actor` header is trusted:

```
curl -s -H 'x-platform-actor: 01JZ0000000000000000000001' http://127.0.0.1:8787/tenants
```

## Auth posture

Secure by default: a real `wrangler deploy` sets no `ALLOW_DEV_ACTOR`, so every
request **fails closed (401)** until real platform-staff auth lands (slice 3).

## Staff access

Who may act on the control plane lives in the `staff_actor` table in D1
(`migrations/0002_staff_roster.sql`), **not** in configuration. One
`PlatformActorId` per human, so the admin log can name who suspended a tenant;
before this every operator shared one hardcoded actor and the trail could not
tell them apart.

**The managed surface is the console's Members view** (`/api/members*` on this
worker, staff-session gated): grant and revoke for the staff roster. Grants made
there record the acting staff member (`added_by`,
`migrations/0003_staff_added_by.sql`), a re-granted member keeps their actor, and
revoking the last active staff member is refused. (Builder-studio access is NOT a
roster here: it is the `builder` entitlement on the tenant, granted in the console
like any SKU and read by the studio via the identity-tenants lookup.) The raw
statements below remain the bootstrap/recovery path:

```sh
# grant access
wrangler d1 execute substrat-control-plane-auth --command \
  "INSERT INTO staff_actor (email, actor, name, added_at)
   VALUES ('someone@substrat.run', '<new ULID>', 'Someone', datetime('now'))"

# revoke it — a tombstone, never a DELETE (K-21): the row is the evidence that
# access was once granted, which is what an audit asks for
wrangler d1 execute substrat-control-plane-auth --command \
  "UPDATE staff_actor SET revoked_at = datetime('now') WHERE email = 'someone@substrat.run'"
```

Mint the actor with any ULID generator; it is that person's identity in the audit
log forever, so it must never be reused or changed.

An empty roster means nobody can act — fail-closed is the correct posture, and
recovery is the grant statement above (which is why the console refuses to revoke
the final member: recovery must never be the only path).

**The control plane holds no credentials.** Staff sign in at the OIDC issuer, and the
session is a signed cookie (`src/staff-auth.ts`); this worker has no sign-up or password
endpoint. The issuer proves the email address and the roster decides whether it may act,
so anyone the issuer admits who is not on the roster gets a 401. A second factor, if one
is wanted, is the issuer's to ask for. Whether destructive actions need more than one
person is kernel open question 14.

The dev-actor stub — which names a subject with cross-tenant reach — is mounted
only under `dev`/test, never in `wrangler.jsonc` (control-plane.md §6).

## Fleet regions

After approval, apply `migrations/0004_regions.sql` and then
`migrations/0005_region_credentials.sql` to the environment’s
`AUTH_DB` through the usual D1 migration process before deploying. In
**Console → Fleet → Regions**, a rostered staff member can register a region
with its storage service’s HTTPS origin, bucket and signing region, base
domain, provider, zone and optional node IDs. Registration is create-only.

The environment owner sets one master key as a control-plane Worker secret
before registering credentials. Use separate keys in test and production.
Use the private operator runbook for the binding and setup commands. The
value is a JSON object with a positive integer `version` and a `key` containing
32 random bytes encoded as base64url. During rotation, `previous` holds
the preceding version and key in the same format.
Enter the deployment-only storage key pair, signing public key, optional
fleet prefix and shared regional platform secret when registering. Save
the shared secret securely for router setup. The console cannot read it back.

The control plane encrypts each record with a fresh AES-256-GCM data key,
then wraps that key with the versioned master key. During rotation the same
Worker secret temporarily includes the preceding version. Successful reads,
including scheduled publication, rewrap that version's data keys. Verify all
records use the new version before retiring the previous key. Missing or
incorrect keys block encrypted deliveries. Existing registrations without
an encrypted record continue using their original Worker bindings.

Select an active installation to record placement for its tenant and app.
The first placement fixes the tenant’s region. Other apps need their own
explicit placement and default to Cloudflare. Recording placement alone
does not publish routes, deploy code or move tenant data.

The scheduled pass publishes a separate directory for each region with its
platform secret configured. It resolves active hostnames for explicitly placed
apps and excludes previews, forks, jurisdiction-pinned scopes and region-pinned
hostnames. A separate three-minute cron replaces the snapshot even when the last
route disappears. The platform sweep continues every 15 minutes.
If the directory cannot list a tenant's hostnames or catch up on its scope
changes, the next publication omits that tenant's routes until reads recover.
If publication stops, the last accepted snapshot expires after 45 minutes.
The control plane sends an encrypted request to `https://control.<base-domain>`
without following redirects. See the [router setup](../router/README.md#managed-regional-directory).

### Pause a region

Staff can pause a region from **Console → Fleet → Regions**, and resume it
there (`POST /api/regions/:id/pause` and `/resume`). The scheduled pass then
asks a paused region nothing and sends it nothing: no health poll, no directory
snapshot and no send. It still reads the region's platform credential, so a
master key rotation reaches it.

Pausing is not harmless to the apps placed there. Suspensions, hostname changes
and new releases stop reaching the region at once. Its router keeps the last
directory it accepted until that is 45 minutes old and then stops resolving its
names, so the region stops serving those apps. No data is touched. Resuming sends
nothing by itself: the next three-minute pass sends a fresh directory. A control
plane rolled back to a version without the pause sends to a paused region again.

A pause is refused while live scopes are placed in the region (the active
primary scopes of its placed apps that are not pinned to a jurisdiction) unless the request names their number in
`acknowledgeScopes`. No app can be placed in a paused region. That number is the
count at the moment of the pause: a new install of an app already placed there can
still go live, and the region does not serve it until resumed. Each pause and
resume is written to the admin log (`pauseRegion`, `resumeRegion`).

Pausing changes only what the scheduled pass does. A configuration change for a
placed app, sign-in settings included, is delivered only while the region still
holds a directory: after those 45 minutes its router answers that the
installation is unavailable, and the change fails with "Regional configuration
unavailable". A regional build can still be deployed, and the health endpoint
still polls when called, so a region can be checked before it is resumed.

### Check regional health

Open **Console → Fleet → Regions** to check each registered router. While the
view is open, it checks again 30 seconds after each result. The staff endpoint
`GET /api/regions/:id/health` sends a fresh encrypted challenge to
`POST https://control.<base-domain>/internal/region-health` with a five-second
timeout. The reply must match this region and challenge. Neither side stores
poll history or changes the registration status.

**Ready** means the router answered and its directory is within the routing
TTL. An empty published directory qualifies. **No directory** or **Directory
expired** means the router answered but cannot route managed traffic.
**Secret missing** means the control plane lacks a usable region platform
secret. **No verified response** covers timeouts, authentication failures and
older routers without the probe. **Check failed** means the console could
not obtain a reading from the control plane. This check covers the regional
control host, without testing individual nodes, apps or storage failover.

### Deploy a signed regional build

Use **Console → Fleet → Regions → Deploy a regional build** for an initialized
celld 0.6.3 fleet. Select the destination and the [signed JSON build](../router/README.md#build-a-regional-deployment).
This replaces the entire fleet worker, including every embedded app release.
The staff route accepts only builds signed for that region. It leaves the
Cloudflare uploader alone.

For legacy registrations only, the bucket credential remains a JSON Worker secret with
`endpoint`, `bucket` and `bucketRegion` (exactly as registered), `keyId`,
`secret` (the S3 access key pair) and `publicKey` (the Ed25519 public JWK's
base64url `x` value). Use a dedicated path-style S3 bucket with conditional
writes. Grant only object writes under `deploy/substrat-region/` and to
`deploy/current.json`, and reads of that pointer and
`deploy/substrat-region/current.json`. No provider API token, bucket listing
or access to tenant state is needed.

For an [isolated test fleet on existing nodes](../router/adopt/README.md),
the credential may also pin a `fleetPrefix` such as `regions/west`. Apply
the access restrictions above under that prefix. Omit it for a dedicated
bucket. The console accepts only the bare bucket name in either case.

Provision the region's platform secret separately in the fleet's `routes`
KV at `platform-secret/<region-id>` before enabling traffic. It must match
the control plane's regional platform secret. Keep the signing private key
off the control plane and out of the fleet.

The control plane uploads the versioned module and manifest before advancing
the named pointer and finally `deploy/current.json`. Success reports the
published version. Node adoption happens later. Only one deploy can run
per region. If another is running, wait for it to finish.

After an interruption or version conflict, inspect both
`deploy/substrat-region/current.json` (named) and `deploy/current.json` (fleet).

- If the named pointer is ahead, retry the original signed file for that pending
  deployment first. For example, if named is B and fleet is A, finish A → B
  before building a successor to B.
- If the pointers agree and the fleet predecessor has changed, rebuild against
  the current fleet version. Never reuse an app release ID for different code.

## Inbound mail: switching on Email Routing (#2611)

The control plane receives mail for scopes' mail-in addresses through its `email()` handler. The
code is deployed with every release; **receiving starts only once an operator does the steps
below by hand**. Nothing in this repo changes DNS or routing rules, and nothing should: wrangler's
`addresses` key is top-level and would claim the rule for both environments.

| | Production | Test |
|---|---|---|
| Receiving domain (`MAIL_IN_DOMAIN`) | `in.substrat.run` | `in-test.substrat.run` |
| Worker the rule targets | `substrat-control-plane` | `substrat-control-plane-test` |
| R2 bucket (`MAIL_IN_BUCKET`) | `substrat-mail-in` | `substrat-mail-in-test` |

**The apex is not ours to touch.** `substrat.run`'s own MX points at another mail provider, and
Email Routing is switched on for the **subdomain only**. Cloudflare's docs say it adds the records
the subdomain needs; they do not promise to leave the apex alone, so the check in step 1 and step
6 is what holds that.

1. **Write down the apex MX** before anything else: `dig +short MX substrat.run`. Keep the output;
   step 6 compares against it.
2. **Create the bucket** if it does not exist (`wrangler r2 bucket list`):
   `wrangler r2 bucket create substrat-mail-in` (and `substrat-mail-in-test`). The control-plane
   deploy binds it, and with no bucket every message is refused.
3. **Add the subdomain.** Dashboard → Email Service → Email Routing → the `substrat.run` zone →
   Settings → Subdomains → add `in` (and `in-test`). If the dashboard offers to add or replace MX
   records **on the apex**, stop: decline, and ask before going on. Only records on the subdomain
   are expected.
4. **Turn on subaddressing** (Email Routing → Settings → Subaddressing). Every address the platform
   mints is `mail+<tag>@<domain>`, matched by one rule for `mail@<domain>`; without subaddressing
   none of them match.
5. **Add one routing rule** per environment: custom address `mail@in.substrat.run`, action *Send to
   a Worker*, target the worker in the table. A subdomain takes no catch-all rule (Cloudflare
   allows one on the apex only), which is why there is one literal rule rather than one per scope.
6. **Check the apex again**: `dig +short MX substrat.run` must print exactly what step 1 did. If it
   does not, remove the subdomain from Email Routing and restore the apex records from step 1.
7. **Check the subdomain**: `dig +short MX in.substrat.run` names Cloudflare's routing MX.
8. **Send a test.** Mail to `mail@in.substrat.run` itself bounces with *No such address* — that bounce
   is the worker answering, since a bare `mail@` is not a minted address. Then request an address
   for a test scope (`mailInAddress` from its worker, or the dashboard) and send to it: the worker's
   logs show `mail-in: received` and then `mail-in: delivered`.

**Turning it off** is removing the rule (mail then bounces at Cloudflare), or removing the subdomain
from Email Routing (no MX, so senders cannot deliver at all). Neither touches the apex. Mail already
accepted stays in the bucket and is delivered by the connector sweep; addresses keep their rows and
work again when the rule is back.

**Limits a sender meets** are set in code, not here: 25 MiB a message (Email Routing's own cap too),
and per address 60 messages an hour and 250 MiB a day (`MAIL_IN_MAX_*` in `@substrat-run/contracts`).
