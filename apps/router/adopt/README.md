# Attach a test fleet to an existing cluster

This is a fresh, isolated installation on three existing celld 0.6.3 nodes.
It reuses the service template, private network, object store and TLS ingress.
It neither imports old SQLite data nor takes over existing hostnames.
Use a disposable dashboard tenant with no customer data or connections. The
first placement pins the tenant. There is no console undo for that pin.

The app half of this procedure is the Meridian demo, which is removed from the
repo: its region bundle is no longer built (`scripts/build-region-apps.mjs`).
Until another app has a region build, only the issuer half can be followed.

## Preflight

* Check clocks, free memory and ports on each node. Confirm private peer
  connectivity, a working path-style S3 endpoint with conditional writes and
  an **empty** dedicated prefix, for example `regions/west`. Stop if existing
  credentials lack access or the dashboard key can read tenant data.
  A prefix organizes objects. It doesn't restrict a key's permissions.
* Choose a base domain you control. Point the three names in [Caddyfile](Caddyfile)
  at one ingress with ports 80/443 and ACME available. Keep all existing sites.
  Replace both occurrences of the example app name and all other example
  domains with the corresponding names under your base. Replace the example
  operator IP with the single trusted setup address. Use direct ingress,
  without a shared proxy or NAT that would admit other users.
* In the dashboard install auth-server and Meridian for the same fresh team.
  Use active, global primary installations and confirm the Meridian owner of
  record and entitlements. In the staff console bind the issuer and Meridian
  names as additional app domains on the corresponding scopes, unpinned.
  Verify control before activating. Stop if domain proof requires a DNS or
  certificate change that would direct the names elsewhere.

## Register and deploy

1. In **Fleet → Regions**, register the region ID, provider, zone, base domain,
   bare bucket name, bucket region, HTTPS storage origin and optional node IDs.
   In the same form enter the
   [deployment credential and shared platform secret](../../control-plane/README.md#deploy-a-signed-regional-build)
   and signing public key. Include the fleet prefix with no leading or
   trailing slash. Confirm **Encrypted** after saving. Keep the signer offline.
   Place both installations. Check the tenant and region before confirming.
2. Build the workspace, then [sign the complete fleet](../README.md#build-a-regional-deployment)
   for the two running version IDs. Use the corresponding release sources.
   In **Deploy a regional build**, select the destination and upload the signed
   JSON. First deployment uses a null predecessor. Record the version. Within
   the prefix celld reads `deploy/current.json`, with the named pointer at
   `deploy/substrat-region/current.json` and immutable modules under the version.
   Pointer paths are relative to the prefix. Never use an existing fleet root.
3. Add a separate systemd instance on each node. Use the same prefixed S3 URI,
   existing node storage credentials, fleet durability, trusted forwarded
   headers and an independent local watch directory. Listen on loopback
   port 8084 and listen and advertise for peers on the node's private address
   at 9084. Start all three. From one node using that instance's environment,
   seed the shared secret into the router KV as documented above.
4. Copy the contents of the matching Meridian app dist to
   `/srv/region/meridian` on ingress. Import the edited fragment alongside
   existing sites, validate the full config and reload. Caddy sets the
   forwarded host and scheme and proxies only to local celld. The control
   host admits only the encrypted publication, configuration and health verbs.
   The two browser sites stay operator-only, including first-admin setup.
5. Keep **Regions** open. Wait for **Ready** after directory publication
   (normally within three minutes). Ready can mean an empty directory.
   Check `celld kv get routes directory/v1/<region-id>` privately. Match both
   hostnames, tenant, scope IDs, verticals and releases. If version IDs were
   unavailable at bootstrap, use non-serving placeholder release labels for
   the initial upload, then rebuild against its version with the observed IDs
   and matching code. Wait for node adoption before continuing.

## Connect a fresh owner

Initialize the issuer through its setup screen from the restricted address.
Use the verified email of the test owner. Confirm the issuer's discovery URL
and that an unrelated address cannot reach setup. Keep the following JSON,
the seat file and the short-lived staff bearer outside the checkout with
owner-only access. The control-plane argument is the trusted HTTPS origin
serving the console API, without a path.

```json
{
  "regionId": "west", "baseDomain": "example.test",
  "tenantId": "<tenant ULID>", "issuerScope": "<issuer scope ULID>",
  "appScope": "<Meridian scope ULID>", "ownerEmail": "<verified owner email>"
}
```

From the built repository root run

```sh
node apps/router/adopt/connect.mjs stage "$origin" "$setup" < "$staffFile"
```

Inspect the private `.seat` file next to the setup JSON. It copies the
dashboard owner ID and current entitlements and reserves that seat for the
specified email. Transfer it securely to one node. In the new service's
environment run `celld kv put routes <printed-key> --path <private-seat-file>`.
Read back with `celld kv get routes <printed-key>` and compare byte for byte
before applying. Without the record a normal configuration only sets sign-in.

```sh
node apps/router/adopt/connect.mjs apply "$origin" "$setup" < "$staffFile"
```

This registers the regional callback directly at the issuer and sends
resources and sign-in via the existing control-plane configure API. Using
the hosted callback instead would send the browser elsewhere. A retry
registers a new client. On failure check both placements, the staged record,
health and the deployed release before retrying. Sign in at
`https://meridian.example.test/api/auth/login?returnTo=%2Fapi%2Fme` under
your base, consent and confirm the expected identity and owner access.
Delete the staged KV key with `celld kv delete routes <printed-key>` and
remove temporary files. Recheck **Ready** and all pre-existing sites.

To contain a failure remove the new import, reload the validated original
config and stop only the new service instances. Preserve the prefix. For a
code rollback sign the prior bundle against the current fleet version.
Placement remains recorded. This test has one ingress, no hosted sweeper,
and a one-time entitlement copy. Keep it restricted. Production ingress,
ongoing reconciliation, failover and cold restore need separate validation.

## Optional custom app domains on a regional ingress

Use this only for public, initialized apps served entirely by the regional
router. Keep the existing control, restricted setup and static UI sites
separate. Reserve their zones and all platform zones in `protectedZones`.
Check for overlapping wildcard sites before adding an import. Each allowed
name must be a lowercase ASCII DNS name with its expected installation IDs.

```json
{
  "regionId": "west",
  "protectedZones": ["region.example.test", "platform.example.test"],
  "upstreams": ["127.0.0.1:8084"],
  "bindings": [
    {
      "hostname": "shop.example.test",
      "tenantId": "replace-with-team-id",
      "scopeId": "replace-with-scope-id",
      "verticalSlug": "shop"
    }
  ]
}
```

[custom-domains.mjs](custom-domains.mjs) reads the authenticated directory
already installed in regional KV. The publisher selects active bindings for
placed apps. Only a matching primary app entry in that region can enable a
site. Keep using Substrat's existing verification process. This tool cannot
activate a pending name or independently prove DNS ownership. Check that the
binding stays active after pointing DNS at ingress, especially when an
existing verification provider depends on the routing CNAME.

1. Save the private configuration outside the web root. Use Node 22+, Caddy
   2.11 and the region's celld CLI environment. Preview with
   `node custom-domains.mjs /etc/region/domains.json`. Use only trusted
   regional HTTP upstreams reachable from this ingress. With several IPv4
   address/port pairs Caddy preserves Host, uses round robin, allows up to
   five seconds for retries and marks failed nodes down for 30 seconds. Keep
   loopback-only listeners local unless private transport already exists.
2. In the directory containing the authoritative `Caddyfile`, create a **new**
   `regional-apps.caddy` containing only `# Generated regional app sites`
   followed by a newline. Add `import regional-apps.caddy` on its own line at
   top level. Validate and load the complete file. Use the same service user,
   Caddy storage, environment and local admin socket for subsequent reloads.
3. Run `node custom-domains.mjs /etc/region/domains.json /etc/caddy` with
   the actual Caddyfile directory as the last argument. Schedule one
   non-overlapping run per minute and serialize other Caddy edits with it.
   The script clears an abandoned candidate and replaces its import only
   on change. Each run validates and requests a reload without forcing it,
   so the next run repairs an interrupted reload. On failure it restores
   any file changed by that run. Alert on failures.
4. Allow ACME validation on the ingress and persist Caddy's certificate
   storage. Each exact site selects Let's Encrypt for issuance and renewal.
   Removal from either input withdraws routing and certificate management
   together on the next successful sync. Each successful read replaces
   `.regional-directory.json` (mode `0600`) in the private Caddyfile directory,
   even when no names remain. On a CLI timeout or read failure, sync uses
   that snapshot only for its original region and only until 45 minutes
   after its original start time. Without a usable snapshot, sync withdraws
   all managed sites. Preview neither reads nor writes this cache. Cached certificates
   can remain until expiry. Withdrawal does not revoke them.

Run `node --test apps/router/adopt/custom-domains.test.mjs` locally. It
adapts the ACME policy offline and runs Caddy with an isolated internal CA
and three simulated backends sharing a test cookie. Public DNS validation,
ACME issuance and renewal, and real cross-node session state need separate
verification before rollout.
