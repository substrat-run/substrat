#!/usr/bin/env node
/**
 * One env file → every platform worker's secrets, dev and prod.
 *
 * The platform is three Cloudflare Workers that share a handful of secrets under
 * DIFFERENT binding names (the control plane's SERVICE_TOKEN is the dashboard's
 * CP_SERVICE_TOKEN, etc.), plus per-worker and external ones (OIDC, CF_API_TOKEN,
 * the GitHub App, SECRET_BOX_KEY). Setting them by hand is the "wrong value / wrong
 * name / wrong worker" class of error. This declares the whole map ONCE and drives it
 * from a single flat env file you can keep in a password manager.
 *
 *   node scripts/secrets.mjs check                 # show the map + what the file covers (no values)
 *   node scripts/secrets.mjs status --env prod     # cross-check the file vs what's LIVE in Cloudflare,
 *                                                  # and probe CF_API_TOKEN's permissions (read-only)
 *   node scripts/secrets.mjs push --env prod       # upload to the deployed workers, THEN re-put
 *                                                  # the pair on every vertical (both rotation steps)
 *   node scripts/secrets.mjs push --env test       # same, for the CI test workers (<name>-test)
 *   node scripts/secrets.mjs verticals --env prod  # just step 2: PLATFORM_SECRET/ROUTER_SECRET on every
 *                                                  # dispatch-namespace vertical script
 *   node scripts/secrets.mjs dev                    # write each worker's .dev.vars for `wrangler dev`
 *   node scripts/secrets.mjs github                 # publish the allow-listed account IDS to
 *                                                  # the repo's Actions VARIABLES (never secrets)
 *
 * --file <path>   override the env file (defaults: secrets/platform.<env>.env, and
 *                 secrets/platform.dev.env for `dev`)
 * --only <worker> restrict to one worker: control-plane | builder | dashboard | router | social-relay
 * --dry-run       print what WOULD be set (secret NAMES only — never values)
 * --allow-incomplete  let `push` proceed with a REQUIRED key blank (it refuses by default;
 *                 `check` exits non-zero on the same condition, so it gates a deploy).
 *                 Both apply to deployed envs only — `--env dev` reports and moves on.
 * --skip-verticals  push the platform workers only, leaving the fleet on the OLD
 *                 PLATFORM_SECRET/ROUTER_SECRET. Correct only when you know those two
 *                 values did not change; see cmdVerticals for what step 2 is for.
 *
 * `push` runs step 2 itself (#979). It used to stop after the three workers and leave a
 * printed reminder, which is how the 2026-08-01 rotation took the hosted fleet down: a
 * rotation is not finished when the platform workers have the new values, it is finished
 * when the verticals verifying against them do.
 *
 * `generate` fills any blank generatable field, so rotating the three shared tokens is
 * `generate --keys SERVICE_TOKEN,PLATFORM_SECRET,ROUTER_SECRET --force` followed by
 * `push` — and unlike a fresh-random-with-no-file rotate, the values survive in the file,
 * which matters because Cloudflare never gives a secret back.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * worker → { <secret name on that worker>: <canonical key in the env file> }.
 *
 * Canonical keys are SHARED where the value must match across workers (SERVICE_TOKEN,
 * PLATFORM_SECRET, ROUTER_SECRET, OIDC_ISSUER) and PREFIXED where each worker holds its
 * own (CP_* / DASH_*) — the console and app are separate OIDC clients, and each worker
 * signs its own cookies. `optional` keys are behavioural config that normally lives in
 * wrangler.jsonc `vars`; set them here only to override. `generatable` keys are the
 * random shared tokens `generate` can fill.
 *
 * `required` lists the secrets a worker cannot do its job without. Everything else is
 * genuinely optional, and that distinction is the point: before it existed, a blank key
 * and an unused key printed the same dot, so a missing one only surfaced as a runtime
 * 500 from whatever feature needed it (CP_SECRET_BOX_KEY, added with #574 and never
 * filled in, took down connection storage exactly this way). `check` now exits non-zero
 * and `push` refuses when a required key is blank.
 */
const MANIFEST = {
  'control-plane': {
    dir: 'apps/control-plane',
    required: [
      'OIDC_ISSUER',
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
      'SESSION_SECRET',
      'SERVICE_TOKEN',
      'PLATFORM_SECRET',
      'ROUTER_SECRET',
      'PUSH_TOKEN_SECRET',
      // #1602: without it, minting a tenant token 501s and the dashboard's tenant
      // credential flow never authenticates — every tenant request the dashboard
      // makes through it comes back a 503. Deploy this on the control plane BEFORE
      // the dashboard that expects it.
      'TENANT_TOKEN_SECRET',
      // Signs a provider consent round's state. Without it every consent round answers 503
      // "not configured"; nothing else changes. Same value on the dashboard, which verifies it.
      'CONNECT_STATE_KEY',
      // Without it the host falls back to `unconfiguredSecretBox` and every connection
      // upsert rejects — the plane cannot store a provider credential at all.
      'SECRET_BOX_KEY',
      'CF_API_TOKEN',
      'CF_ACCOUNT_ID',
    ],
    secrets: {
      OIDC_ISSUER: 'OIDC_ISSUER',
      OIDC_CLIENT_ID: 'CP_OIDC_CLIENT_ID',
      OIDC_CLIENT_SECRET: 'CP_OIDC_CLIENT_SECRET',
      SESSION_SECRET: 'CP_SESSION_SECRET',
      // Optional second issuer (`/api/auth/login?idp=alt`): all three or none. The client pair is
      // THIS worker's client at that issuer; the issuer URL is shared. Blanking them does not
      // switch it off (push skips blanks, deletes nothing): `wrangler secret delete` the three.
      OIDC_ALT_ISSUER: 'OIDC_ALT_ISSUER',
      OIDC_ALT_CLIENT_ID: 'CP_OIDC_ALT_CLIENT_ID',
      OIDC_ALT_CLIENT_SECRET: 'CP_OIDC_ALT_CLIENT_SECRET',
      // How each client's secret reaches the issuer's token endpoint: `post` (default) or `basic`.
      // Per client as REGISTERED at that issuer, which refuses the other; shared by the three apps.
      OIDC_TOKEN_AUTH: 'OIDC_TOKEN_AUTH',
      OIDC_ALT_TOKEN_AUTH: 'OIDC_ALT_TOKEN_AUTH',
      SERVICE_TOKEN: 'SERVICE_TOKEN',
      PLATFORM_SECRET: 'PLATFORM_SECRET',
      ROUTER_SECRET: 'ROUTER_SECRET',
      // PKCS8 Ed25519, base64url. Signs audience `platform`. Not the router's key. Optional until a store driver is served.
      STORE_PLATFORM_KEY: 'STORE_PLATFORM_KEY',
      // Not secret: the raw Ed25519 public keys (base64url, comma-separated) a store script
      // verifies each audience with (#2287). The control plane uploads store scripts and writes
      // them in. A list, so a key rotates as: add the new public key, switch the signer, drop the old.
      STORE_CALLER_PUBLIC_KEYS: 'STORE_CALLER_PUBLIC_KEYS',
      STORE_PLATFORM_PUBLIC_KEYS: 'STORE_PLATFORM_PUBLIC_KEYS',
      // RFC wire-signing (K-58): the control plane's own wire key, issuer `platform`. Not the
      // store key. Read only while WIRE_SIGN is `on`. Runbook: secrets/wire-keys.md.
      WIRE_PLATFORM_KEY: 'WIRE_PLATFORM_KEY',
      // The control plane's `sign` flag: `on` signs its calls to a deployment. Unset is off.
      WIRE_SIGN: 'WIRE_PLATFORM_SIGN',
      // Not secret: the raw public keys a deployment verifies each issuer with, the key in use and a
      // standby. The control plane uploads deployments, so it holds both lists.
      WIRE_ROUTER_PUBLIC_KEYS: 'WIRE_ROUTER_PUBLIC_KEYS',
      WIRE_PLATFORM_PUBLIC_KEYS: 'WIRE_PLATFORM_PUBLIC_KEYS',
      // Which deployments an upload gives the two lists to: `off`, `canary:<vertical>` or `fleet`.
      // Not secret. Push skips a blank and deletes nothing, so going back is writing `off`.
      WIRE_KEYS_ROLLOUT: 'WIRE_KEYS_ROLLOUT',
      PUSH_TOKEN_SECRET: 'CP_PUSH_TOKEN_SECRET',
      // A DEDICATED value (#1602) — never the push-token secret and never
      // PLATFORM_SECRET, same reasoning as PUSH_TOKEN_SECRET above but its own key,
      // so a compromised push token and a compromised tenant credential stay two
      // separate incidents.
      TENANT_TOKEN_SECRET: 'CP_TENANT_TOKEN_SECRET',
      // Signs (here) and verifies (the dashboard) a provider consent round's state. One shared
      // canonical key, because both halves must agree; its own value, never PLATFORM_SECRET's
      // (both workers refuse an equal one). Never given to a pushed vertical.
      CONNECT_STATE_KEY: 'CONNECT_STATE_KEY',
      // Seals connection credentials in the directory (#574) — the CP's own box,
      // deliberately NOT the dashboard's key (different stores, independent rotation).
      SECRET_BOX_KEY: 'CP_SECRET_BOX_KEY',
      SECRET_BOX_KEY_ID: 'CP_SECRET_BOX_KEY_ID',
      GITHUB_APP_ID: 'GITHUB_APP_ID',
      GITHUB_APP_SLUG: 'GITHUB_APP_SLUG',
      GITHUB_APP_PRIVATE_KEY: 'GITHUB_APP_PRIVATE_KEY',
      CF_API_TOKEN: 'CF_API_TOKEN',
      CF_ACCOUNT_ID: 'CF_ACCOUNT_ID',
      CF_SAAS_ZONE_ID: 'CF_SAAS_ZONE_ID',
      // Behavioural config — override wrangler.jsonc `vars` only if set in the file.
      // (PLATFORM_BASE_DOMAINS is deliberately NOT here: it is a checked-in `vars`
      // entry (#423), and a secret cannot share a name with a var.)
      CF_SAAS_ROUTING_TARGET: 'CF_SAAS_ROUTING_TARGET',
      CF_SAAS_SSL_METHOD: 'CF_SAAS_SSL_METHOD',
      // #990: the four retention windows and the sender address. Read by the worker,
      // documented only in a wrangler.jsonc comment until now — so `check` reported
      // full coverage on a deployment that had never chosen a retention policy, and
      // the only way to see what a plane was actually configured with was to read the
      // worker's source. Every one of them is opt-in and unset by default (each reap
      // is irreversible), which is exactly why the map has to NAME them: an
      // unnamed-and-unset var and a deliberately-unset one print the same nothing.
      SCOPE_RETENTION_DAYS: 'CP_SCOPE_RETENTION_DAYS',
      TENANT_RETENTION_DAYS: 'CP_TENANT_RETENTION_DAYS',
      SCOPE_BACKUP_RETENTION_DAYS: 'CP_SCOPE_BACKUP_RETENTION_DAYS',
      ACCESS_LOG_RETENTION_DAYS: 'CP_ACCESS_LOG_RETENTION_DAYS',
      // The From address on mail the plane sends on a vertical's behalf (the
      // `emailSender` relay). Its own key, not the dashboard's DASH_EMAIL_FROM:
      // different senders, and a shared key would make one worker's choice the other's.
      EMAIL_FROM: 'CP_EMAIL_FROM',
      // The support desk's verification secret — what the console's identity claim is
      // signed with (`/api/support/identity`). ONE canonical key for both platform
      // apps, because they embed the SAME desk and a desk verifies against exactly one
      // secret: two keys here would let the console and the dashboard drift onto
      // different halves of a rotation, and only one of them would work.
      // Optional: unset ⇒ neither app carries a support bubble.
      SUPPORT_WIDGET_SECRET: 'SUPPORT_WIDGET_SECRET',
      // Reads the Tier-2 Iceberg lake with R2 SQL — a read-only token scoped to substrat-lake,
      // minted by scripts/env-provision.mjs as substrat-<env>-lake-sql. Optional: unset, the plane simply serves no lake
      // query. Set, it switches the event reads on (#1334) wherever the worker's LAKE_BUCKET var is
      // set, as prod's is: run `pnpm lake:smoke` before the first push that carries it.
      // Read-only on purpose. The catalog's write token is NOT interchangeable with
      // this and is never pushed to a worker (see STORE_ONLY below).
      R2_SQL_TOKEN: 'R2_LAKE_SQL_TOKEN',
      // #2365 phase 1: the review runner's reader half. All optional and unset by default: with
      // no REVIEW_MODEL every staff review ends `skipped: no model configured`. The model is a
      // `cloudflare:<model>` spec on the gateway row, reached over HTTP with a gateway credential
      // pair under this worker's own keys.
      // REVIEW_PLATFORM_TENANT is the platform team's tenant id the usage line is filed under.
      REVIEW_MODEL: 'CP_REVIEW_MODEL',
      REVIEW_PLATFORM_TENANT: 'CP_REVIEW_PLATFORM_TENANT',
      // The caps, each optional (defaults in apps/control-plane/src/review-job.ts and review-diff.ts).
      REVIEW_MAX_DIFF_BYTES: 'CP_REVIEW_MAX_DIFF_BYTES',
      REVIEW_MAX_INPUT_TOKENS: 'CP_REVIEW_MAX_INPUT_TOKENS',
      REVIEW_MAX_OUTPUT_TOKENS: 'CP_REVIEW_MAX_OUTPUT_TOKENS',
      // The default daily limit on a tenant's review spend, in dollars. Unset fails closed: a
      // tenant whose `review` entitlement carries no quota has no review read by the model.
      REVIEW_DAILY_SPEND_LIMIT_USD: 'CP_REVIEW_DAILY_SPEND_LIMIT_USD',
      CLOUDFLARE_AI_BASE_URL: 'CP_CLOUDFLARE_AI_BASE_URL',
      CLOUDFLARE_AI_API_TOKEN: 'CP_CLOUDFLARE_AI_API_TOKEN',
    },
  },
  builder: {
    dir: 'apps/builder',
    // The shell only. The model-provider keys below are deliberately NOT required: the
    // studio resolves whichever providers are configured, so a plane running one provider
    // is a supported deployment, not a half-configured one.
    required: ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'SESSION_SECRET', 'CP_SERVICE_TOKEN'],
    secrets: {
      // Staff-only studio (#625): OIDC + session only — the shell holds NO
      // model-provider keys; those arrive with #626 (ContainerWorkspace).
      OIDC_ISSUER: 'OIDC_ISSUER',
      OIDC_CLIENT_ID: 'BUILDER_OIDC_CLIENT_ID',
      OIDC_CLIENT_SECRET: 'BUILDER_OIDC_CLIENT_SECRET',
      SESSION_SECRET: 'BUILDER_SESSION_SECRET',
      // Optional second issuer (`/api/auth/login?idp=alt`): all three or none. The client pair is
      // THIS worker's client at that issuer; the issuer URL is shared. Blanking them does not
      // switch it off (push skips blanks, deletes nothing): `wrangler secret delete` the three.
      OIDC_ALT_ISSUER: 'OIDC_ALT_ISSUER',
      OIDC_ALT_CLIENT_ID: 'BUILDER_OIDC_ALT_CLIENT_ID',
      OIDC_ALT_CLIENT_SECRET: 'BUILDER_OIDC_ALT_CLIENT_SECRET',
      // How each client's secret reaches the issuer's token endpoint: `post` (default) or `basic`.
      // Per client as REGISTERED at that issuer, which refuses the other; shared by the three apps.
      OIDC_TOKEN_AUTH: 'OIDC_TOKEN_AUTH',
      OIDC_ALT_TOKEN_AUTH: 'OIDC_ALT_TOKEN_AUTH',
      // The control plane's SERVICE_TOKEN, under the studio's name for it —
      // membership lookups (/internal/builder/identity-tenants), dashboard-style.
      CP_SERVICE_TOKEN: 'SERVICE_TOKEN',
      // Model-provider keys (#626): the DO resolves models from these — the
      // container/image NEVER carries them (§5.3, §10). D-53: each provider is
      // a disclosed subprocessor of the customer's code.
      ANTHROPIC_API_KEY: 'BUILDER_ANTHROPIC_API_KEY',
      DASHSCOPE_API_KEY: 'BUILDER_DASHSCOPE_API_KEY',
      DASHSCOPE_BASE_URL: 'BUILDER_DASHSCOPE_BASE_URL',
      CLOUDFLARE_AI_BASE_URL: 'BUILDER_CLOUDFLARE_AI_BASE_URL',
      CLOUDFLARE_AI_API_TOKEN: 'BUILDER_CLOUDFLARE_AI_API_TOKEN',
    },
  },
  dashboard: {
    dir: 'apps/dashboard',
    required: [
      'OIDC_ISSUER',
      'OIDC_CLIENT_ID',
      'OIDC_CLIENT_SECRET',
      'SESSION_SECRET',
      'CP_SERVICE_TOKEN',
      // Seals the dashboard's own GitHub App connections — its directory, not the CP's.
      'SECRET_BOX_KEY',
      'GITHUB_APP_ID',
      'GITHUB_APP_SLUG',
      'GITHUB_APP_PRIVATE_KEY',
      // Verifies the consent rounds and connect links a vertical starts. Without it each one
      // lands as "not configured", while the dashboard's own links keep working.
      'CONNECT_STATE_KEY',
      // Read only to refuse a CONNECT_STATE_KEY set to the same value.
      'PLATFORM_SECRET',
    ],
    secrets: {
      OIDC_ISSUER: 'OIDC_ISSUER',
      OIDC_CLIENT_ID: 'DASH_OIDC_CLIENT_ID',
      OIDC_CLIENT_SECRET: 'DASH_OIDC_CLIENT_SECRET',
      SESSION_SECRET: 'DASH_SESSION_SECRET',
      // Optional second issuer (`/api/auth/login?idp=alt`): all three or none. The client pair is
      // THIS worker's client at that issuer; the issuer URL is shared. Blanking them does not
      // switch it off (push skips blanks, deletes nothing): `wrangler secret delete` the three.
      OIDC_ALT_ISSUER: 'OIDC_ALT_ISSUER',
      OIDC_ALT_CLIENT_ID: 'DASH_OIDC_ALT_CLIENT_ID',
      OIDC_ALT_CLIENT_SECRET: 'DASH_OIDC_ALT_CLIENT_SECRET',
      // How each client's secret reaches the issuer's token endpoint: `post` (default) or `basic`.
      // Per client as REGISTERED at that issuer, which refuses the other; shared by the three apps.
      OIDC_TOKEN_AUTH: 'OIDC_TOKEN_AUTH',
      OIDC_ALT_TOKEN_AUTH: 'OIDC_ALT_TOKEN_AUTH',
      // The control plane's SERVICE_TOKEN, under the dashboard's name for it.
      CP_SERVICE_TOKEN: 'SERVICE_TOKEN',
      PLATFORM_SECRET: 'PLATFORM_SECRET',
      CONNECT_STATE_KEY: 'CONNECT_STATE_KEY',
      SECRET_BOX_KEY: 'SECRET_BOX_KEY',
      SECRET_BOX_KEY_ID: 'SECRET_BOX_KEY_ID',
      GITHUB_APP_ID: 'GITHUB_APP_ID',
      GITHUB_APP_SLUG: 'GITHUB_APP_SLUG',
      GITHUB_APP_PRIVATE_KEY: 'GITHUB_APP_PRIVATE_KEY',
      // The App's OAuth client (App settings → Client ID, Client secrets): asks the person for
      // their GitHub authorization when a connection is made. Without both, new connections are paused.
      GITHUB_APP_CLIENT_ID: 'GITHUB_APP_CLIENT_ID',
      GITHUB_APP_CLIENT_SECRET: 'GITHUB_APP_CLIENT_SECRET',
      // Must equal the App settings' webhook secret (per-PR previews, github-webhook.ts).
      GITHUB_APP_WEBHOOK_SECRET: 'GITHUB_APP_WEBHOOK_SECRET',
      EMAIL_FROM: 'DASH_EMAIL_FROM',
      // The same desk secret the console holds — see the control plane's note above.
      SUPPORT_WIDGET_SECRET: 'SUPPORT_WIDGET_SECRET',
      // The Fortnox Developer Portal client pair (#1220) — platform secrets behind the
      // dashboard's Fortnox Connect button + connect links. Optional: unset, the
      // consent flow answers "not configured" and the paste-credential path remains.
      FORTNOX_CLIENT_ID: 'FORTNOX_CLIENT_ID',
      FORTNOX_CLIENT_SECRET: 'FORTNOX_CLIENT_SECRET',
    },
  },
  router: {
    dir: 'apps/router',
    required: ['PLATFORM_SECRET', 'ROUTER_SECRET'],
    secrets: {
      PLATFORM_SECRET: 'PLATFORM_SECRET',
      ROUTER_SECRET: 'ROUTER_SECRET',
      // PKCS8 Ed25519, base64url. Signs audience `caller`. Optional until a store driver is served.
      STORE_CALLER_KEY: 'STORE_CALLER_KEY',
      // RFC wire-signing (K-58): the router's own wire key, issuer `router`. Not the store key.
      // Read only while WIRE_SIGN is `on`. Runbook: secrets/wire-keys.md.
      WIRE_ROUTER_KEY: 'WIRE_ROUTER_KEY',
      // The router's `sign` flag: `on` signs every dispatch and peer invocation. Unset is off.
      WIRE_SIGN: 'WIRE_ROUTER_SIGN',
    },
  },
  // id.substrat.net (#1544): the platform's own OAuth client per upstream. A provider whose
  // keys are blank stays dark — its whole surface, discovery included, answers 404 — so each
  // provider is optional and goes live by filling its keys and pushing. RELAY_-prefixed so
  // the GitHub OAuth App never reads as the GitHub App the dashboard holds.
  'social-relay': {
    dir: 'apps/social-relay',
    required: ['PLATFORM_SECRET'],
    secrets: {
      PLATFORM_SECRET: 'PLATFORM_SECRET',
      GOOGLE_CLIENT_ID: 'RELAY_GOOGLE_CLIENT_ID',
      GOOGLE_CLIENT_SECRET: 'RELAY_GOOGLE_CLIENT_SECRET',
      GITHUB_CLIENT_ID: 'RELAY_GITHUB_CLIENT_ID',
      GITHUB_CLIENT_SECRET: 'RELAY_GITHUB_CLIENT_SECRET',
      APPLE_CLIENT_ID: 'RELAY_APPLE_CLIENT_ID',
      APPLE_TEAM_ID: 'RELAY_APPLE_TEAM_ID',
      APPLE_KEY_ID: 'RELAY_APPLE_KEY_ID',
      APPLE_PRIVATE_KEY: 'RELAY_APPLE_PRIVATE_KEY',
    },
  },
};

/**
 * The scope-store envelope's keys (K-52), one signer per audience: the canonical name of the
 * PKCS8 private key, the worker that signs with it, and the public-key list every store script
 * is uploaded with. The control plane uploads store scripts, so it alone maps both lists.
 * `tools/store-keys.mts` generates and checks these; `tools/secrets-coverage.mjs` holds the
 * manifest, both env templates and secrets/README.md to them.
 */
const STORE_KEY_AUDIENCES = {
  caller: { privateKey: 'STORE_CALLER_KEY', signer: 'router', publicKeys: 'STORE_CALLER_PUBLIC_KEYS' },
  platform: { privateKey: 'STORE_PLATFORM_KEY', signer: 'control-plane', publicKeys: 'STORE_PLATFORM_PUBLIC_KEYS' },
};
/** The worker that uploads store scripts, and so holds both public-key lists. */
const STORE_KEY_UPLOADER = 'control-plane';

/**
 * The wire envelope's keys (RFC wire-signing §6, K-58), the same shape as the store's, one signer
 * per issuer: the router signs `router`, the control plane `platform`. Each list carries the key in
 * use and a standby whose private half is held offline. The control plane uploads deployments, so
 * it alone maps both lists. `pnpm wire-keys` generates and checks these; `tools/secrets-coverage.mjs`
 * holds the manifest, both env templates and secrets/README.md to them.
 */
const WIRE_KEY_ISSUERS = {
  router: { privateKey: 'WIRE_ROUTER_KEY', signer: 'router', publicKeys: 'WIRE_ROUTER_PUBLIC_KEYS' },
  platform: { privateKey: 'WIRE_PLATFORM_KEY', signer: 'control-plane', publicKeys: 'WIRE_PLATFORM_PUBLIC_KEYS' },
};
/** The worker that uploads deployments, and so holds both wire public-key lists. */
const WIRE_KEY_UPLOADER = 'control-plane';

/**
 * Canonical keys the file carries that NO worker should ever receive → `key: why`.
 *
 * `push` already only walks MANIFEST, so these are excluded by construction; the list
 * exists so `check` can SAY so. Before it, a key in the file that no worker mapped
 * printed nothing at all — indistinguishable from a typo, which is the same defect
 * #990 fixed for unset-but-needed vars, in the other direction. A key leaves the file
 * only through a MANIFEST mapping, to the worker(s) among the four that map it — so a
 * credential that belongs in one service's config is in no danger of being pushed; the
 * danger is that it sits unmapped and unread, which is why it must be visibly marked
 * as not travelling (secrets/README.md, #862).
 */
const STORE_ONLY = {
  R2_LAKE_CATALOG_TOKEN: 'minted by scripts/env-provision.mjs, handed to each lake sink by scripts/lake-provision.mjs — lives in the sink config',
  R2_LAKE_SEND_TOKEN: 'only for a sender outside Workers; the shipper uses a [[pipelines]] binding',
  CF_DEPLOY_TOKEN: 'minted by scripts/env-provision.mjs — what wrangler deploys with, here and in CI',
};

/**
 * Keys `github` may publish as repository VARIABLES → `key: why CI needs it`.
 *
 * An explicit allow-list, and that is the whole safety property. This file's other job
 * is pushing credentials to every production worker, so a subcommand that also writes
 * the repository's CI configuration has to be unable to carry one across: `github`
 * refuses any key not named here, which makes "it pushed PLATFORM_SECRET to a public
 * repo's variables" not a mistake that can be made.
 *
 * VARIABLES, never secrets. These are identifiers rather than credentials — masking them
 * would only make a failed deploy harder to read — and a secret pushed here would be
 * unreadable afterwards, so drift could never be detected. If something genuinely secret
 * ever needs to reach CI, it wants its own command with its own reasoning, not this list.
 */
const GITHUB_VARIABLES = {
  CF_D1_AUTH_DB_ID: 'the staff-roster D1, which the committed wrangler config does not name',
  CF_D1_AUTH_DB_ID_TEST: 'the same for the test env',
  CF_KV_ROUTES_ID: 'the routing read model KV namespace (#3395), which the committed wrangler configs do not name',
  CF_KV_ROUTES_ID_TEST: 'the same for the test env',
  CF_KV_DASHBOARD_ROUTES_ID: "the dashboard's own directory's read model KV namespace (K-68), never the router's",
  CF_KV_DASHBOARD_ROUTES_ID_TEST: 'the same for the test env',
  CF_PIPELINE_OUTBOX_STREAM_ID: 'the Tier-2 outbox stream (#1334) — CHANGES on every lake --recreate',
  CF_PIPELINE_DIRECTORY_STREAM_ID: 'the directory lake stream (K-70) — CHANGES on every `lake --lake directory --recreate`',
  CF_PIPELINE_BROKER_DELIVERY_STREAM_ID: 'the delivery broker\'s delivery-events stream (#3472), spliced into BROKER_DELIVERY_LAKE_STREAM — CHANGES on every `lake --lake delivery --recreate`',
};

/** Canonical keys `generate` fills when blank — the random shared/session tokens. */
const GENERATABLE = [
  'SERVICE_TOKEN',
  'PLATFORM_SECRET',
  'ROUTER_SECRET',
  'CP_SESSION_SECRET',
  'DASH_SESSION_SECRET',
  'BUILDER_SESSION_SECRET',
  'CP_PUSH_TOKEN_SECRET',
  'CP_TENANT_TOKEN_SECRET',
  'CONNECT_STATE_KEY',
  'SECRET_BOX_KEY', // base64 of 32 bytes (AES-256); the rest are hex
  'CP_SECRET_BOX_KEY', // base64 of 32 bytes — the control plane's connection box (#574)
];

// ── arg parsing ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const cmd = argv[0];
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name) => argv.includes(`--${name}`);
const env = flag('env') ?? 'prod';
const only = flag('only');
const dryRun = has('dry-run');

// `required` gates DEPLOYED environments only. `secrets/platform.dev.env` is throwaway
// and legitimately partial (its README says so) — a local machine with no CF token is a
// working dev setup, not a broken deploy, so dev reports the gaps without failing.
const enforcingRequired = env !== 'dev';
const workers = Object.entries(MANIFEST).filter(([name]) => !only || name === only);
if (only && workers.length === 0) fail(`unknown --only worker '${only}' (control-plane | builder | dashboard | router | social-relay)`);

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

/** Parse a flat env file: KEY=VALUE, `#` comments, optional double-quotes, `\n` escapes. */
function parseEnvFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    fail(`env file not found: ${path}\n  copy the template: cp ${path}.example ${path}`);
  }
  return parseEnvText(text);
}

/** The grammar `parseEnvFile` reads, on text. `tools/store-keys.mts` reads the same file with it. */
function parseEnvText(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\n/g, '\n');
    }
    if (val !== '') out[key] = val;
  }
  return out;
}

const defaultFile = cmd === 'dev' ? 'secrets/platform.dev.env' : `secrets/platform.${env}.env`;
const filePath = join(ROOT, flag('file') ?? defaultFile);

/**
 * Why the file's CONNECT_STATE_KEY cannot be pushed, or `null`. The workers refuse a key that is
 * short or equal to another secret they hold, but each sees only its own; the file sees every
 * value, so this refuses a key equal to ANY other key in it, whichever worker holds that one.
 */
function connectStateKeyGap(values) {
  const key = values.CONNECT_STATE_KEY;
  if (!key) return null; // a blank one is the `required` gate's to report
  if (key.length < 32) return 'CONNECT_STATE_KEY is shorter than 32 characters';
  const same = Object.keys(values).filter((k) => k !== 'CONNECT_STATE_KEY' && values[k] === key);
  return same.length ? `CONNECT_STATE_KEY must be a value of its own, but equals ${same.join(', ')}` : null;
}

// ── commands ───────────────────────────────────────────────────────────────────
function resolveForWorker(cfg, values) {
  const set = {}; // { secretName: value }
  const missing = []; // canonical keys with no value in the file
  const missingRequired = []; // ...of those, the ones the worker cannot run without
  const required = new Set(cfg.required ?? []);
  for (const [secretName, canonical] of Object.entries(cfg.secrets)) {
    const v = values[canonical];
    if (v === undefined || v === '') {
      missing.push(canonical);
      if (required.has(secretName)) missingRequired.push({ secretName, canonical });
    } else set[secretName] = v;
  }
  return { set, missing, missingRequired, required };
}

function cmdCheck() {
  const values = parseEnvFile(filePath);
  console.log(`env file: ${filePath}\n`);
  const gaps = [];
  for (const [name, cfg] of workers) {
    const { set, missingRequired, required } = resolveForWorker(cfg, values);
    console.log(`● ${name}  (${cfg.dir})`);
    for (const [secretName, canonical] of Object.entries(cfg.secrets)) {
      const present = set[secretName] !== undefined;
      const req = required.has(secretName);
      const mark = present ? '✓' : req ? '✗' : '·';
      const via = secretName === canonical ? '' : `  ← ${canonical}`;
      const note = present ? '' : req ? '   (REQUIRED — unset)' : '   (unset)';
      console.log(`    ${mark} ${secretName}${via}${note}`);
    }
    for (const m of missingRequired) gaps.push({ worker: name, ...m });
    console.log();
  }
  // Deliberately kept in the file and deliberately not pushed — named so the reader can
  // tell that apart from an oversight.
  console.log('● store-only  (kept in this file, never pushed to a worker)');
  for (const [key, why] of Object.entries(STORE_ONLY)) {
    const present = values[key] !== undefined;
    console.log(`    ${present ? '✓' : '·'} ${key}${present ? '' : '  (unset)'}   ${why}`);
  }
  console.log();
  console.log('✓ = will be set   · = blank, optional (skipped)   ✗ = blank but REQUIRED.');
  console.log('Values are never printed.');
  // A key no worker maps and STORE_ONLY does not name does nothing whatsoever — almost
  // always a misspelled canonical key, occasionally a provider credential that belongs
  // in connectors.env. Reported, not fatal: a filled file may legitimately carry notes
  // of its own, and refusing would break every existing checkout to catch a typo.
  const mapped = new Set(Object.values(MANIFEST).flatMap((cfg) => Object.values(cfg.secrets)));
  const unmapped = Object.keys(values).filter((k) => !mapped.has(k) && !(k in STORE_ONLY));
  if (unmapped.length) {
    console.log(`\n· ${unmapped.length} key(s) in the file that nothing reads (typo? belongs in connectors.env?):`);
    for (const k of unmapped) console.log(`    ${k}`);
  }
  const keyGap = connectStateKeyGap(values);
  if (keyGap) {
    console.error(`\n✗ ${keyGap} — regenerate it: node scripts/secrets.mjs generate --env ${env} --keys CONNECT_STATE_KEY --force`);
    if (enforcingRequired) process.exit(1);
  }
  if (gaps.length) {
    const out = enforcingRequired ? console.error : console.log;
    out(`\n${enforcingRequired ? '✗' : '·'} ${gaps.length} required secret(s) missing from ${filePath}:`);
    for (const g of gaps) out(`    ${g.worker}: ${g.secretName}  ← ${g.canonical}`);
    out(`\n  fill them (generatable ones: node scripts/secrets.mjs generate --env ${env} --keys <KEY>)`);
    if (enforcingRequired) process.exit(1);
    console.log('  (env dev — reported, not enforced)');
  }
}

/** Names of secrets currently set on a deployed worker (values are never returned by CF). */
function liveSecretNames(dir, envFlag) {
  const res = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'list', ...envFlag], {
    cwd: join(ROOT, dir),
    encoding: 'utf8',
  });
  if (res.status !== 0) return null; // not logged in / worker not deployed
  try {
    const json = res.stdout.slice(res.stdout.indexOf('['));
    return new Set(JSON.parse(json).map((x) => x.name));
  } catch {
    return null;
  }
}

/**
 * The control plane's CF_API_TOKEN, asked for what a push needs before a tenant's push asks it
 * (#3814). Each probe is one read-only call; a 401/403 names the permission the token lacks.
 * Containers: D-85's uploader creates a container application per pass box, and lists them on a
 * 409, both under Account → Containers → Edit, so a token without it fails the first push of a
 * vertical declaring a container-placed job with a bare "Authentication error".
 */
const TOKEN_PROBES = [
  {
    what: 'Containers',
    path: (account) => `/accounts/${account}/containers/applications?per_page=1`,
    lacks: 'CF_API_TOKEN lacks Account → Containers → Edit (needed by D-85 container passes)',
  },
];

/**
 * Runs {@link TOKEN_PROBES} against the account. Returns one line per probe: `ok`, or the
 * failure with its status. Never prints or returns the token.
 */
async function probeTokenPermissions({ token, accountId, fetchFn = fetch }) {
  const results = [];
  for (const p of TOKEN_PROBES) {
    let res;
    try {
      res = await fetchFn(`https://api.cloudflare.com/client/v4${p.path(accountId)}`, { headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      results.push({ what: p.what, ok: false, message: `${p.what}: could not reach the Cloudflare API (${e?.message ?? e})` });
      continue;
    }
    if (res.ok) results.push({ what: p.what, ok: true });
    else if (res.status === 401 || res.status === 403) results.push({ what: p.what, ok: false, message: `${p.lacks} (${res.status})` });
    else results.push({ what: p.what, ok: false, message: `${p.what}: the probe answered ${res.status}` });
  }
  return results;
}

async function cmdStatus() {
  const values = parseEnvFile(filePath);
  const envFlag = env === 'prod' ? [] : ['--env', env];
  console.log(`file: ${filePath}   vs   LIVE Cloudflare secrets (env: ${env})\n`);
  console.log('  L = set in Cloudflare   F = present in the file   (CF never returns values)\n');
  for (const [name, cfg] of workers) {
    const { set, required } = resolveForWorker(cfg, values);
    const live = liveSecretNames(cfg.dir, envFlag);
    console.log(`● ${name}${live === null ? '  (could not list — wrangler login?)' : ''}`);
    for (const secretName of Object.keys(cfg.secrets)) {
      const inFile = set[secretName] !== undefined;
      const inCf = live === null ? null : live.has(secretName);
      const l = inCf === null ? '?' : inCf ? 'L' : '·';
      const f = inFile ? 'F' : '·';
      // A required secret that is live nowhere is the one line worth shouting about:
      // the worker is deployed and running without it.
      const note =
        inCf === false && required.has(secretName) && !inFile
          ? '  ✗ REQUIRED, not live and not in the file — this worker is running without it'
          : inCf && !inFile
            ? "  live, not in file (write-only — can't be exported)"
            : !inCf && inFile
              ? '  in file, NOT live → push will set it'
              : '';
      console.log(`    [${l}${f}] ${secretName}${note}`);
    }
    console.log();
  }
  // What the control plane's token can do, not only that it is set: a missing permission is
  // otherwise found by a tenant's push.
  if (env === 'dev') return;
  if (!values.CF_API_TOKEN || !values.CF_ACCOUNT_ID) {
    console.log('● CF_API_TOKEN permissions  (skipped: CF_API_TOKEN or CF_ACCOUNT_ID is not in the file)');
    return;
  }
  console.log('● CF_API_TOKEN permissions  (read-only probes)');
  const results = await probeTokenPermissions({ token: values.CF_API_TOKEN, accountId: values.CF_ACCOUNT_ID });
  for (const r of results) console.log(r.ok ? `    ✓ ${r.what}` : `    ✗ ${r.message}`);
  if (results.some((r) => !r.ok)) {
    console.error(`\n✗ fix the token's permissions: pnpm env:provision --env ${env}${env === 'prod' ? ' --confirm-prod' : ''} updates it in place`);
    process.exitCode = 1;
  }
}

/**
 * Whether this `push` also runs the vertical re-put (#979).
 *
 * Only a DEPLOYED env has a dispatch namespace, so `dev` never does. `--only` is a
 * deliberately partial push at one worker, which is not a rotation. `--skip-verticals`
 * is the escape for the case where PLATFORM_SECRET/ROUTER_SECRET did not change and the
 * fleet walk is just slow.
 */
const pushRunsVerticals =
  (env === 'prod' || env === 'test') && !only && !has('skip-verticals');

/** What `cmdVerticals` cannot run without — checked BEFORE the push, not after. */
const VERTICALS_KEYS = ['CF_API_TOKEN', 'CF_ACCOUNT_ID', 'PLATFORM_SECRET', 'ROUTER_SECRET'];

async function cmdPush() {
  const values = parseEnvFile(filePath);
  const envFlag = env === 'prod' ? [] : ['--env', env];
  console.log(`Pushing secrets from ${filePath}  (env: ${env})${dryRun ? '  [dry-run]' : ''}\n`);
  // Refuse BEFORE setting anything: a half-configured worker is the failure mode this
  // whole distinction exists to prevent. `--allow-incomplete` is the deliberate override
  // (a scratch env that genuinely runs without some feature).
  const gaps = workers.flatMap(([name, cfg]) =>
    resolveForWorker(cfg, values).missingRequired.map((m) => ({ worker: name, ...m })),
  );
  if (gaps.length && enforcingRequired && !has('allow-incomplete')) {
    console.error(`✗ ${gaps.length} required secret(s) blank in ${filePath} — nothing pushed:`);
    for (const g of gaps) console.error(`    ${g.worker}: ${g.secretName}  ← ${g.canonical}`);
    fail('fill them, or pass --allow-incomplete to push anyway');
  }
  const keyGap = connectStateKeyGap(values);
  if (keyGap && enforcingRequired) fail(`${keyGap} — nothing pushed`);
  // Same discipline for step 2, and for a sharper reason: refusing here costs a retry,
  // whereas discovering it after the workers are pushed leaves the platform on the new
  // values and the whole fleet on the old ones — the 2026-08-01 outage exactly.
  // (`--allow-incomplete` can get past the gate above with these blank.)
  if (pushRunsVerticals) {
    const missing = VERTICALS_KEYS.filter((k) => !values[k]);
    if (missing.length) {
      console.error(`✗ ${missing.join(', ')} blank in ${filePath} — nothing pushed.`);
      console.error('  push finishes the rotation by re-putting PLATFORM_SECRET/ROUTER_SECRET on');
      console.error('  every deployed vertical, and cannot do that without them.');
      fail('fill them, or pass --skip-verticals to push the platform workers only');
    }
  }
  for (const [name, cfg] of workers) {
    const { set } = resolveForWorker(cfg, values);
    const names = Object.keys(set);
    if (names.length === 0) {
      console.log(`● ${name}: nothing to set (all keys blank) — skipped`);
      continue;
    }
    console.log(`● ${name}: ${names.join(', ')}`);
    if (dryRun) continue;
    const res = spawnSync('pnpm', ['exec', 'wrangler', 'secret', 'bulk', ...envFlag], {
      cwd: join(ROOT, cfg.dir),
      input: JSON.stringify(set),
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    if (res.status !== 0) fail(`wrangler secret bulk failed for ${name} (exit ${res.status})`);
  }
  // Step 2, in the same command. A rotation that stops here has updated the three
  // platform workers and left every deployed vertical verifying against the old pair.
  if (pushRunsVerticals && dryRun) {
    // A dry run stays local. Step 2's listing is a live Cloudflare GET, so doing it here
    // would make `--dry-run` exit non-zero on a bad token while writing nothing —
    // `verticals --env <env> --dry-run` is the command that shows the fleet.
    console.log('\n[dry-run] would then re-put PLATFORM_SECRET, ROUTER_SECRET on every');
    console.log(`          vertical — see \`node scripts/secrets.mjs verticals --env ${env} --dry-run\``);
  } else if (pushRunsVerticals) {
    console.log('\n── rotation step 2: the fleet ─────────────────────────────────────');
    await cmdVerticals();
  } else if (env === 'prod' || env === 'test') {
    console.log(
      `\n! vertical re-put SKIPPED (${only ? `--only ${only}` : '--skip-verticals'}). If PLATFORM_SECRET or`,
    );
    console.log('  ROUTER_SECRET changed, run `node scripts/secrets.mjs verticals --env ' + env + '`');
    console.log('  now — until it runs, every hosted app rejects the router and the control plane.');
  }
  if (!dryRun) console.log('\n✓ done. Redeploy the affected workers so a NEW secret takes effect on the next deploy.');
}

function cmdDev() {
  const values = parseEnvFile(filePath);
  console.log(`Writing .dev.vars from ${filePath}${dryRun ? '  [dry-run]' : ''}\n`);
  for (const [name, cfg] of workers) {
    const { set } = resolveForWorker(cfg, values);
    const lines = Object.entries(set).map(([k, v]) =>
      v.includes('\n') ? `${k}="${v.replace(/\n/g, '\\n')}"` : `${k}=${v}`,
    );
    const dest = join(ROOT, cfg.dir, '.dev.vars');
    console.log(`● ${name}: ${Object.keys(set).length} vars → ${cfg.dir}/.dev.vars`);
    if (!dryRun) writeFileSync(dest, lines.join('\n') + (lines.length ? '\n' : ''));
  }
  if (!dryRun) console.log('\n✓ .dev.vars written (gitignored). `wrangler dev` / the dev servers load them automatically.');
}

function cmdGenerate() {
  const path = filePath;
  let text = readFileSync(path, 'utf8'); // must already exist
  const values = parseEnvFile(path);
  // `--keys A,B` restricts to a subset (e.g. just the shared cross-worker tokens);
  // `--force` overwrites even a key that already has a value (a deliberate rotation).
  const only = flag('keys')?.split(',').map((s) => s.trim());
  const force = has('force');
  const targets = only ? GENERATABLE.filter((k) => only.includes(k)) : GENERATABLE;
  if (only) {
    const unknown = only.filter((k) => !GENERATABLE.includes(k));
    if (unknown.length) fail(`not generatable: ${unknown.join(', ')} (generatable: ${GENERATABLE.join(', ')})`);
  }
  let filled = 0;
  for (const key of targets) {
    if (values[key] && !force) continue;
    const value = generateValue(key);
    // Replace a blank `KEY=` line if present, else append.
    const re = new RegExp(`^(${key}=).*$`, 'm');
    if (re.test(text)) text = text.replace(re, `$1${value}`);
    else text += `${text.endsWith('\n') ? '' : '\n'}${key}=${value}\n`;
    filled++;
  }
  writeFileSync(path, text);
  console.log(filled ? `✓ filled ${filled} blank generatable secret(s) in ${path}` : `nothing to fill in ${path}`);
}

/**
 * Re-put the two platform verification secrets on EVERY vertical script in the env's
 * dispatch namespace. Vertical scripts receive PLATFORM_SECRET/ROUTER_SECRET as baked-in
 * bindings at deploy time (wfp.ts injectSecrets) — so a `push` that rotates them updates
 * the three platform workers but leaves every already-deployed vertical verifying against
 * the OLD values: the router's node assertion is rejected (users locked out) and the
 * control plane's /internal/* calls 403 (Data tab, config delivery, provisioning). This
 * is rotation step 2; without it the fleet is down until each vertical redeploys.
 * (2026-08-01: the first prod rotation shipped without this and took every hosted app
 * offline until the secrets were re-put by hand.)
 */
/**
 * Every script in the dispatch namespace, following Cloudflare's pages.
 *
 * It used to ask for `?per_page=100` once and take whatever came back. A namespace
 * holds one script per deployed vertical VERSION, not per vertical, so 100 is a
 * ceiling the fleet grows through — and the failure is silent in the worst way: the
 * walk reports success having skipped every script past the first page, which is the
 * same fleet-down state as not running step 2 at all, minus the clue.
 */
async function listScripts(api, headers, namespace) {
  const ids = [];
  for (let page = 1; ; page++) {
    const res = await (await fetch(`${api}/scripts?per_page=100&page=${page}`, { headers })).json();
    if (!res.success) fail(`could not list ${namespace} scripts (page ${page}): ${JSON.stringify(res.errors)}`);
    const batch = res.result ?? [];
    ids.push(...batch.map((r) => r.id));
    // Stop on the first short/empty page, and independently on the reported total — a
    // full last page with no `result_info` would otherwise loop forever.
    const total = res.result_info?.total_count;
    if (batch.length === 0 || batch.length < 100) break;
    if (typeof total === 'number' && ids.length >= total) break;
  }
  return ids;
}

async function cmdVerticals() {
  if (env !== 'prod' && env !== 'test') fail(`--env must be prod or test for verticals (got '${env}')`);
  const values = parseEnvFile(filePath);
  const namespace = env === 'prod' ? 'substrat-verticals' : 'substrat-verticals-test';
  for (const key of VERTICALS_KEYS) {
    if (!values[key]) fail(`${key} is blank in ${filePath}`);
  }
  const api = `https://api.cloudflare.com/client/v4/accounts/${values.CF_ACCOUNT_ID}/workers/dispatch/namespaces/${namespace}`;
  const headers = { Authorization: `Bearer ${values.CF_API_TOKEN}`, 'Content-Type': 'application/json' };
  const scripts = await listScripts(api, headers, namespace);
  console.log(`● ${namespace}: ${scripts.length} script(s) × PLATFORM_SECRET, ROUTER_SECRET${dryRun ? '  [dry-run]' : ''}`);
  if (dryRun) {
    for (const s of scripts) console.log(`    ${s}`);
    return;
  }
  let failures = 0;
  for (const script of scripts) {
    for (const name of ['PLATFORM_SECRET', 'ROUTER_SECRET']) {
      const res = await (
        await fetch(`${api}/scripts/${script}/secrets`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ name, text: values[name], type: 'secret_text' }),
        })
      ).json();
      if (!res.success) {
        failures++;
        console.error(`    ✗ ${script} ${name}: ${JSON.stringify(res.errors)}`);
      }
    }
  }
  if (failures) fail(`${failures} secret put(s) failed`);
  console.log('✓ done. Vertical scripts verify router/platform calls with the current secrets immediately.');
}

/**
 * A fresh value for a GENERATABLE key. Every *_SECRET_BOX_KEY wants base64 of 32 raw bytes;
 * the worker refuses anything that does not decode to exactly 32 ("must decode to 32 bytes").
 * Keying this off the exact name minted CP_SECRET_BOX_KEY as 64 hex chars, which decodes to 48
 * and is rejected. The rest are opaque hex tokens, where the encoding carries no meaning.
 */
function generateValue(key) {
  return key.endsWith('SECRET_BOX_KEY') ? randBase64(32) : randHex(32);
}

function randHex(bytes) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function randBase64(bytes) {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64');
}

/**
 * Publish the allow-listed ids to the repository's GitHub Actions variables.
 *
 * `tools/wrangler-config.mjs` resolves them from `process.env` before this file, which is
 * how one declaration serves both paths — but only if CI actually holds them. Doing it by
 * hand works exactly once and then rots: the stream id changes on every
 * `pnpm lake:provision --recreate --apply`, and a stale one means the control plane ships events
 * nowhere, silently, until somebody redeploys.
 *
 * Values are compared, never printed. A variable is readable back (that is what makes it
 * a variable), so this can say "unchanged" honestly instead of re-pushing blind.
 */
async function cmdGithub() {
  const values = parseEnvFile(filePath);
  const probe = spawnSync('gh', ['variable', 'list', '--json', 'name,value'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (probe.status !== 0) {
    fail(
      'could not list the repository variables — is the GitHub CLI installed and logged in?\n' +
        '  `gh auth status` should show a token with the `repo` scope, which is what Actions\n' +
        '  variables are covered by.',
    );
  }
  let live = new Map();
  try {
    live = new Map(JSON.parse(probe.stdout).map((v) => [v.name, v.value]));
  } catch {
    fail('could not parse `gh variable list` output');
  }

  console.log(`GitHub Actions variables from ${filePath}${dryRun ? '  [dry-run]' : ''}\n`);
  let changed = 0;
  for (const [key, why] of Object.entries(GITHUB_VARIABLES)) {
    const want = values[key];
    if (!want) {
      console.log(`    · ${key}  (blank in the file — skipped)   ${why}`);
      continue;
    }
    if (live.get(key) === want) {
      console.log(`    = ${key}  unchanged`);
      continue;
    }
    const verb = live.has(key) ? 'updates' : 'creates';
    console.log(`    ● ${key}  ${verb}   ${why}`);
    changed += 1;
    if (dryRun) continue;
    const res = spawnSync('gh', ['variable', 'set', key, '--body', want], { cwd: ROOT, stdio: 'inherit' });
    if (res.status !== 0) fail(`gh variable set ${key} failed (exit ${res.status})`);
  }
  console.log(`\n${changed === 0 ? 'nothing to do' : `${changed} variable(s) ${dryRun ? 'would change' : 'set'}`}.`);
  console.log('Values are never printed. Anything not in GITHUB_VARIABLES is refused by construction.');
}

// Guarded so `tools/secrets-coverage.mjs` can import MANIFEST without running a
// command (and risking a `push`/`github` side effect) as a side effect of `import`.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  switch (cmd) {
    case 'check':
      cmdCheck();
      break;
    case 'status':
      await cmdStatus();
      break;
    case 'push':
      await cmdPush();
      break;
    case 'verticals':
      await cmdVerticals();
      break;
    case 'dev':
      cmdDev();
      break;
    case 'generate':
      cmdGenerate();
      break;
    case 'github':
      await cmdGithub();
      break;
    default:
      // Lines 3–31 of this file: the intro, the command list and the flags. Kept as a
      // slice rather than a duplicated string so the help cannot drift from the header.
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(2, 31).join('\n').replace(/^ \*?/gm, ''));
      if (cmd) fail(`unknown command '${cmd}'`);
  }
}

export {
  MANIFEST,
  probeTokenPermissions,
  TOKEN_PROBES,
  connectStateKeyGap,
  GENERATABLE,
  STORE_KEY_AUDIENCES,
  STORE_KEY_UPLOADER,
  WIRE_KEY_ISSUERS,
  WIRE_KEY_UPLOADER,
  generateValue,
  parseEnvText,
};
