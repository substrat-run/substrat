/**
 * The auth-server's HTTP surface (`routes.ts`, the conventional harness name), split from
 * `worker.ts` so it never touches
 * `cloudflare:workers` and node tests can drive it with a fake `AUTH` namespace.
 *
 * Which issuer DO answers depends on how the request arrived:
 *
 *   - HOSTED (dispatch namespace, behind the router): the router asserts
 *     `hostname → (tenant, scope)` in signed headers (K-26), and the SCOPE id names the
 *     DO — one issuer per installed Auth Server app.
 *   - STANDALONE (own worker, own hostname, no router): no assertion ⇒ the fixed
 *     single-issuer name — the original deployment shape, unchanged.
 *
 * The platform surface (K-31) is `/internal/*`, gated by `PLATFORM_SECRET`:
 * `/internal/provision` materializes an instance, `/internal/configure` delivers config,
 * `/internal/reconcile` answers the sweep's re-provision (#1660), writing nothing,
 * `/internal/tables` answers the §5.4 introspection reads (secrets redacted in the DO),
 * `/internal/export` dumps an instance in full and `/internal/delete-scope` wipes one
 * (#590 — backed-up reap, wipe, and data-carrying rebind), `/internal/preview-client`
 * mints and deletes a preview's own client (#1704), and `/internal/machine-client` ensures
 * and removes an app's machine client (#3134), and `/internal/managed-client` ensures and
 * removes a managed tenant's sign-in client (#3261), and `/internal/studio-client` ensures
 * and removes the studio's sign-in client for a tenant (D-94), and `/internal/platform-requests` (list,
 * history, settle) is the platform's drain over the issuer's intent journal (#3374);
 * every OTHER `/internal/*` path answers a JSON 501 — NEVER the SPA fallback. (A platform
 * call once fell through to the SPA catch-all, returned 200 text/html, and surfaced as
 * "Provisioning failed — internal error" in the dashboard. The fallback route and its
 * test pin the fix.)
 */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { secretMatches } from '@substrat-run/contracts/wire-auth';
import {
  tenantId,
  scopeId,
  principalId,
  readScopeTableInput,
  MACHINE_CLIENT_PATH,
  machineClientEnsure,
  machineClientPause,
  machineClientRemove,
  MANAGED_CLIENT_PATH,
  managedClientEnsure,
  managedClientPause,
  managedClientRemove,
  OUTSIDE_API_ENFORCED,
  STUDIO_CLIENT_PATH,
  studioClientEnsure,
  studioClientRemove,
  PLACES_DISCOVERY_PATH,
  platformRequestFailure,
  platformRequestFilter,
  platformRequestId,
  platformRequestStatus,
  PREVIEW_CLIENT_PATH,
  previewClientCheck,
  previewClientMint,
  previewClientRetire,
  substratError,
  TOKEN_EXCHANGE_GRANT_TYPE,
  ISSUER_DELIVERY_MODE_PATH,
  ISSUER_REWIND_PATH,
  issuerPointTake,
  issuerRewindAddress,
  issuerRewindEnd,
  issuerRewindCheck,
  issuerRewindSettle,
  issuerRewindStart,
  ISSUER_MAIL_BROKER_AFTER_HEADER,
  ISSUER_MAIL_BROKER_START,
  environmentName,
} from '@substrat-run/contracts';
import { brokerName } from '@substrat-run/kernel';
import { toldDeliveryModeOf } from './broker-handoff.js';
import {
  readRoutedNode,
  RouterAssertionError,
  assertPlatformCall,
  PlatformCallError,
  invocationLog,
  problemResponse,
  refuseStatus,
} from '@substrat-run/vertical-host';
import { ISSUER_CLOSED, type AuthServerStub, type IssuerRewindOutcome, type PreviewClientOutcome } from './do-contract.js';
import { indexHtml, serveAsset } from './assets.js';
import { TEMPLATED_PATHS, templatedPage } from './page-template.js';
import { PAGE_PATH_HEADER, type PageTemplateAnswer } from './page-template-data.js';
import { log, noteVersion } from './log.js';
import type { HealClaim } from './social-relay-heal.js';
import { runHeal, type HealTransport } from './social-relay-self.js';

/**
 * The worker env, structurally: `AUTH` is the real `DurableObjectNamespace<AuthServerDO>`
 * in production and a plain fake in tests (method params are bivariant, so both satisfy
 * this). `ROUTER_SECRET`/`PLATFORM_SECRET` are injected by the WfP uploader on the hosted
 * path and simply unset on a standalone deploy.
 */
export interface Env {
  AUTH: { idFromName(name: string): unknown; get(id: unknown): unknown };
  /** Optional issuer pin; unset ⇒ the issuer derives from each request's own origin. */
  PUBLIC_ORIGIN?: string;
  /** Shared secret the router presents (K-26). Unset ⇒ standalone (no router expected). */
  ROUTER_SECRET?: string;
  /** Shared secret the platform presents to provision here (K-31). Unset ⇒ refused. */
  PLATFORM_SECRET?: string;
  /** The id of the version being served, injected by the platform (`src/log.ts`). */
  SUBSTRAT_VERSION_ID?: string;
  /** The control plane, which platform sign-in's self-heal asks (#1544), with no credential. Unset standalone. */
  CONTROL_PLANE_URL?: string;
  /** K-74 (#3695): the app's delivery broker, supplied by the uploader to a hosted issuer. Unset standalone. */
  SUBSTRAT_DELIVERY_BROKER?: { idFromName(name: string): unknown; get(id: unknown): unknown };
  /** The app's name in its broker's (`brokerName`). */
  SUBSTRAT_VERTICAL?: string;
}

/** The STANDALONE issuer's fixed DO name — one deployment, one issuer (the original shape). */
const STANDALONE_ISSUER = 'auth-server';

function stubFor(env: Env, name: string): AuthServerStub {
  return env.AUTH.get(env.AUTH.idFromName(name)) as AuthServerStub;
}

/**
 * The issuer DO for THIS request: the routed scope's own issuer behind the router, the
 * fixed single issuer standalone. Present-but-wrong router headers are a 400, never a
 * fall-through — collapsing them into "standalone" would let a spoofed assertion reach
 * the shared fixed-name DO.
 *
 * Routed assertions are honored ONLY when `ROUTER_SECRET` is configured. A standalone
 * deploy has a PUBLIC route, so an unsigned `x-substrat-scope` header is attacker
 * reachable — honoring it would let a stranger address (and bootstrap) a phantom issuer
 * DO under the real hostname. No secret ⇒ every request is the one standalone issuer.
 */
function issuerFor(env: Env, req: Request): AuthServerStub {
  if (!env.ROUTER_SECRET) return stubFor(env, STANDALONE_ISSUER);
  let routed;
  try {
    routed = readRoutedNode(req.headers, { expectedSecret: env.ROUTER_SECRET });
  } catch (e) {
    if (e instanceof RouterAssertionError) throw new HTTPException(400, { message: e.message });
    throw e;
  }
  return stubFor(env, routed ? routed.scopeId : STANDALONE_ISSUER);
}

/** Throw 403 unless the request proves it came from the platform (fails closed unconfigured). */
function assertPlatform(env: Env, req: Request): void {
  try {
    assertPlatformCall(req.headers, { expectedSecret: env.PLATFORM_SECRET });
  } catch (e) {
    if (e instanceof PlatformCallError) throw new HTTPException(403, { message: e.message });
    throw e;
  }
}

// Accepted only inside an authenticated platform call. Never read from config.
const installerSetup = z.object({ scopeId, principal: principalId, predecessor: principalId.optional(), expiresAt: z.number().int() });

function checkSetup(scope: string, entries: { key: string; value: string }[], proof?: z.infer<typeof installerSetup>, owner?: string) {
  const values = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
  if (!proof && !Object.hasOwn(values, 'ADMIN_PASSWORD')) return;
  const now = Date.now();
  if (!proof || !secretMatches(proof.scopeId, scope) || (owner && !secretMatches(proof.principal, owner)) ||
      proof.expiresAt <= now || proof.expiresAt > now + 60_000) {
    throw new HTTPException(403, { message: 'Save the initial credentials from the installing account.' });
  }
  if (values.ADMIN_PASSWORD === undefined) return;
  if (!z.string().email().safeParse(values.ADMIN_EMAIL?.trim()).success) {
    throw new HTTPException(400, { message: 'Provide the admin email with the password.' });
  }
  if (values.ADMIN_PASSWORD.length < 8 || values.ADMIN_PASSWORD.length > 128) {
    throw new HTTPException(400, { message: 'Admin password must be at least 8 and at most 128 characters.' });
  }
}

const provisionInstanceBody = z.object({
  installerSetup: installerSetup.optional(),
  tenantId,
  scopeId,
  owner: principalId,
  slug: z.string().min(1),
  name: z.string().min(1),
  /** Per-instance config delivered WITH provisioning (e.g. the bootstrap ADMIN_*). */
  config: z.record(z.string().min(1), z.string()).optional(),
});

const configureInstanceBody = z.object({
  installerSetup: installerSetup.optional(),
  scopeId,
  // Empty is a question rather than a delivery: it writes nothing, and the answer still says what
  // this issuer enforces (`enforces` below). Never with an installer's proof, which comes with settings.
  entries: z.array(z.object({ key: z.string().min(1), value: z.string() })),
}).refine((b) => b.entries.length > 0 || !b.installerSetup, { message: 'an installer setup carries settings', path: ['entries'] });

/**
 * What this issuer enforces, in every `/internal/configure` answer. The platform reads it before it
 * delivers anything that is safe only where it is enforced: an app's API resource and its list of
 * outside apps go only to an issuer naming `OUTSIDE_API_ENFORCED` (#4395), which is this release on.
 */
const ENFORCES = [OUTSIDE_API_ENFORCED] as const;

const app = new Hono<{ Bindings: Env }>();

// FIRST, before any route: Hono composes handlers in registration order and stops at the
// one that answers, so a route registered above this line would never be logged. The line
// it writes is what attributes this vertical's invocations to the tenant they served —
// see `invocationLog`'s header for why the router cannot supply that from its side.
app.use(
  '*',
  invocationLog<Env>({
    // The same answer this worker gives `readRoutedNode` in `nodeFor`: the line is written
    // from a VERIFIED assertion, never from the header. No ALLOW_DEV_NODE here — a
    // standalone issuer with no ROUTER_SECRET serves one node and asserts no tenant, so
    // it writes no lines, which is the honest answer rather than a forgeable one.
    routerSecret: (env) => env.ROUTER_SECRET,
  }),
);

// Second: every line this isolate writes names the version that wrote it (`src/log.ts`).
app.use('*', async (c, next) => {
  noteVersion(c.env);
  await next();
});

app.get('/api/setup-state', async (c) => c.json(await issuerFor(c.env, c.req.raw).issuerState()));

app.post('/api/setup', () => {
  throw new HTTPException(403, { message: 'The installer completes setup in the dashboard.' });
});

/**
 * Platform sign-in's self-heal (#1544, `src/social-relay-self.ts`): this install asking the
 * platform to register it at the social relay. Made HERE, on the worker's request path, and never
 * from inside the issuer DO: the platform proves which install is calling only for a worker's own
 * subrequests, and that proof is all it is asked with — no credential (#3374 (d)(2)). Absent
 * without the control plane's URL — standalone.
 */
function healTransport(env: Env): HealTransport | undefined {
  if (!env.CONTROL_PLANE_URL) return undefined;
  return {
    controlPlaneUrl: env.CONTROL_PLANE_URL,
    fetch: (input, init) => globalThis.fetch(input, init),
  };
}

function forwardAdmin(c: Context<{ Bindings: Env }>, issuer: AuthServerStub): Promise<Response> {
  const url = new URL(c.req.url);
  url.pathname = url.pathname.replace('/api/admin', '/__admin');
  return issuer.fetch(new Request(url, c.req.raw));
}

/** Work the response does not wait for: the runtime's `waitUntil`, or a detached promise without one. */
function inBackground(c: Context<{ Bindings: Env }>, task: Promise<void>): void {
  try {
    c.executionCtx.waitUntil(task);
  } catch {
    // No execution context (a node harness): the task runs on, unawaited. It never rejects.
    void task;
  }
}

/** The automatic attempt: the DO decides whether one is due and remembers what it came to. */
async function autoHeal(issuer: AuthServerStub, transport: HealTransport): Promise<void> {
  try {
    const claim = await issuer.claimSocialRelayHeal();
    if (!claim) return;
    const result = await runHeal(claim, 'auto', transport);
    await issuer.recordSocialRelayHeal(claim.attempt, result);
    log.info('social relay self-heal', { trigger: 'auto', ...result });
  } catch (e) {
    log.error('social relay self-heal failed', { trigger: 'auto', error: e });
  }
}

/**
 * The Connections page's read. Answered by the admin API like every other admin read, and once it
 * has answered — so only for an administrator — the automatic attempt runs behind it, never
 * holding the page.
 */
app.get('/api/admin/providers', async (c) => {
  const issuer = issuerFor(c.env, c.req.raw);
  const res = await forwardAdmin(c, issuer);
  const transport = healTransport(c.env);
  if (res.ok && transport) inBackground(c, autoHeal(issuer, transport));
  return res;
});

/**
 * The operator's "Set up platform sign-in". The admin API claims it (its gate is the one editing a
 * provider passes); the worker asks the platform and answers with what it said.
 */
app.post('/api/admin/social-relay/sync', async (c) => {
  const issuer = issuerFor(c.env, c.req.raw);
  const transport = healTransport(c.env);
  if (!transport) return refuseStatus(c, 501, 'platform sign-in is not available on this issuer');
  const res = await forwardAdmin(c, issuer);
  if (!res.ok) return res;
  const claim = (await res.json()) as HealClaim;
  const result = await runHeal(claim, 'manual', transport);
  await issuer.recordSocialRelayHeal(claim.attempt, result);
  log.info('social relay self-heal', { trigger: 'manual', ...result });
  return c.json({ result });
});

/**
 * The issuer's OWN admin API — the relying-party registry and the sign-up setting, which
 * Better Auth has no endpoints for. Forwarded whole to the issuer DO (`/__admin/*`), where
 * the `admin` gate and the SQLite both live; the worker adds no gate of its own, exactly as
 * it adds none in front of Better Auth's admin API below. MUST precede the SPA catch-all.
 */
app.all('/api/admin/*', (c) => forwardAdmin(c, issuerFor(c.env, c.req.raw)));

/** The verified subject + role behind the current session, or null (the SPA's session probe). */
app.get('/api/session', async (c) => {
  const res = await issuerFor(c.env, c.req.raw).fetch(
    new Request(`${new URL(c.req.url).origin}/__session`, { headers: c.req.raw.headers }),
  );
  return c.json(await res.json());
});

/**
 * What the signed-out login and consent screens may know about the client that sent someone
 * here: its theme (`src/branding.ts`) and the sign-in methods it accepts
 * (`src/sign-in-policy.ts`). Public and ungated on purpose — an unknown, a disabled and an
 * unconfigured client id all answer with the issuer's plain defaults, so it discloses nothing
 * about the registry, unlike a name lookup (which stays behind the plugin's signed-query
 * prelogin endpoint). What an operator DOES configure here is visible by construction: it
 * decides what the screen draws, which is a thing the visitor is about to see anyway.
 */
app.get('/api/client-options', async (c) => {
  const url = new URL(c.req.url);
  url.pathname = '/__client-options';
  const res = await issuerFor(c.env, c.req.raw).fetch(new Request(url, { headers: c.req.raw.headers }));
  return c.json(await res.json());
});

/**
 * Whether the app a pending consent is for may call the team's other apps as the person (#3360),
 * for the consent screen to say so. Answers one boolean, and `true` only to a signed-in person.
 */
app.post('/api/consent-reach', async (c) => {
  const url = new URL(c.req.url);
  url.pathname = '/__consent-reach';
  const res = await issuerFor(c.env, c.req.raw).fetch(
    new Request(url, { method: 'POST', headers: c.req.raw.headers, body: await c.req.text() }),
  );
  c.header('cache-control', 'no-store');
  return c.json(await res.json());
});

/**
 * The identifier-first screen's second step (`resolveSignInRoute`): given the address typed,
 * which way in does this client offer it? Public like `/api/client-options`, and for the same
 * reason — it answers from the client's policy and the address's DOMAIN, never from whether
 * an account exists, so it cannot be used to find out who has registered.
 */
app.post('/api/sign-in-route', async (c) => {
  const url = new URL(c.req.url);
  url.pathname = '/__sign-in-route';
  const res = await issuerFor(c.env, c.req.raw).fetch(
    new Request(url, { method: 'POST', headers: c.req.raw.headers, body: await c.req.text() }),
  );
  return c.json(await res.json());
});

/**
 * OIDC discovery and the RFC 8414 authorization-server metadata, at the ROOT — where a
 * standard relying party looks, deriving `{issuer}/.well-known/openid-configuration` from the
 * issuer it was configured with.
 *
 * This used to REWRITE the path: the 1.6 plugin served the document under the Better Auth
 * base path, so the root was an alias onto `/api/auth/.well-known/…`. `oauthProvider` answers
 * the root itself, and that alias now points at a 404 — so this forwards the request
 * unchanged and the rewriting is gone rather than kept "just in case".
 */
app.get('/.well-known/:document{(openid-configuration|oauth-authorization-server)}', (c) =>
  issuerFor(c.env, c.req.raw).fetch(c.req.raw),
);

/**
 * A login's PLACES (#1670, `src/places.ts`) — where it holds a principal, across every app
 * that signs in at this issuer. Three routes, and none of them is Better Auth's:
 *
 *   - `GET /api/account/places` — the signed-in login's own entries. Forwarded to the DO as a
 *     FRESH request carrying only the headers: no query string reaches it, so `?sub=` and the
 *     like cannot even be read, let alone honoured.
 *   - `POST /api/places/report` — a vertical's report that a `sub` is, or is no longer, bound
 *     in its app. Authenticated as the OIDC client the platform registered for that app.
 *   - `GET /.well-known/substrat-places` — where to report. A vertical reports only to an
 *     issuer that answers this, so an external issuer never receives a report.
 *
 * All three MUST precede the SPA catch-all.
 */
app.get('/api/account/places', (c) =>
  issuerFor(c.env, c.req.raw).fetch(
    new Request(`${new URL(c.req.url).origin}/__places`, { headers: c.req.raw.headers }),
  ),
);

app.post('/api/places/report', async (c) =>
  issuerFor(c.env, c.req.raw).fetch(
    new Request(`${new URL(c.req.url).origin}/__places/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await c.req.text(),
    }),
  ),
);

app.get(PLACES_DISCOVERY_PATH, (c) => {
  const origin = c.env.PUBLIC_ORIGIN ?? new URL(c.req.url).origin;
  return c.json({ report_endpoint: `${origin}/api/places/report` });
});

/**
 * RFC 8693 token exchange (#1824, `src/token-exchange.ts`) shares the token endpoint with the
 * plugin's own grants, and the plugin implements none of it. So a form POST whose `grant_type`
 * is token exchange goes to the DO's `/__token-exchange`, and anything else — every other
 * grant, and any body this does not read as a form — reaches the plugin exactly as it came:
 * the grant is read from a CLONE, so the original body is still unread when it is passed on.
 * MUST precede the Better Auth forward below.
 */
app.post('/api/auth/oauth2/token', async (c) => {
  const issuer = issuerFor(c.env, c.req.raw);
  if (c.req.header('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    const body = await c.req.raw.clone().text();
    if (new URLSearchParams(body).get('grant_type') === TOKEN_EXCHANGE_GRANT_TYPE) {
      const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
      const authorization = c.req.header('authorization');
      if (authorization) headers.authorization = authorization;
      return issuer.fetch(
        new Request(`${new URL(c.req.url).origin}/__token-exchange`, { method: 'POST', headers, body }),
      );
    }
  }
  return issuer.fetch(c.req.raw);
});

// The whole Better Auth surface — sign-in/up, password reset, the OIDC endpoints
// (authorize, token, userinfo, jwks, register, endsession), and the admin API — lives in the
// issuer DO. The worker only forwards; it never runs Better Auth itself. Better Auth's own
// admin endpoints enforce the `admin` role, so no extra gating is needed here.
app.on(['GET', 'POST', 'OPTIONS'], '/api/auth/*', (c) => issuerFor(c.env, c.req.raw).fetch(c.req.raw));

/**
 * The Auth0 Management API subset (#3107, `src/management-api.ts`), where Auth0 serves both
 * halves: `POST /oauth/token` for the machine client's token, and `/api/v2/*` for the API. The
 * DO answers both, the token request under a control path so it cannot be reached as one of
 * Better Auth's own. Every method reaches `/api/v2/*`, so one this subset does not serve is
 * the API's own 501 and never the admin SPA below.
 */
app.post('/oauth/token', (c) => {
  const url = new URL(c.req.url);
  url.pathname = '/__oauth-token';
  return issuerFor(c.env, c.req.raw).fetch(new Request(url, c.req.raw));
});
app.all('/api/v2/*', (c) => issuerFor(c.env, c.req.raw).fetch(c.req.raw));

/**
 * The SCIM 2.0 server (#2941, `src/scim.ts`), answered by the DO. Every method reaches it, so one
 * it does not serve is SCIM's own 501 and never the admin SPA below.
 */
app.all('/scim/v2/*', (c) => issuerFor(c.env, c.req.raw).fetch(c.req.raw));

/**
 * Provision ONE instance on the platform's instruction (K-31). The shared control plane
 * owns this scope's directory row + entitlements already; the vertical's job is only its
 * OWN state — waking the scope's issuer DO materializes it (schema + signing secret), and
 * the metadata write records what it is. Platform-secret gated; NOT under `/api/*`.
 * Idempotent (the reconciliation sweep re-runs exactly this). The DO is addressed by the
 * BODY's scope id — a platform call carries no router assertion.
 */
app.post('/internal/provision', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = provisionInstanceBody.parse(await c.req.json());
  const config = body.config ? Object.entries(body.config).map(([key, value]) => ({ key, value })) : undefined;
  checkSetup(body.scopeId, config ?? [], body.installerSetup, body.owner);
  const issuer = stubFor(c.env, body.scopeId);
  await issuer.provisionInstance(
    { tenantId: body.tenantId, scopeId: body.scopeId, slug: body.slug, name: body.name },
    config,
    body.installerSetup?.principal,
  );
  const result = body.installerSetup ? { administratorReady: !(await issuer.issuerState()).needsSetup } : undefined;
  return c.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: body.owner, result }, 201);
});

/**
 * Reconcile ONE instance on the platform's instruction (#1660): the control plane's
 * post-promote sweep (#1172, #1653) and the console's "Re-run provisioning" both ask, and
 * both write a receipt on a 2xx. Without this route the catch-all below answered 501, so
 * every install of this listed vertical was asked again on every pass.
 *
 * NOT a re-run of `/internal/provision`: a reconcile's body carries no `slug` or `name`
 * (vertical-host's `reconcileBody`), so re-recording the instance would blank them. It
 * wakes the scope's issuer — which is what brings its schema to the served version — and
 * checks the install is one the issuer recorded. An install it never recorded is a 409,
 * as vertical-host's reconcile answers one ("no owner of record … re-run the full install"):
 * a 2xx would write a receipt for a provision that never happened. The tenant must match
 * too, for the same reason.
 *
 * The owner is not echoed: this issuer keeps no owner-of-record (its admins live in its own
 * user table), and the CLI prints `(unknown)` for an absent one. Entitlements, identity
 * links and connection grants ride the body too and are ignored — `/internal/provision`
 * ignores them as well.
 */
const reconcileInstanceBody = z.object({ tenantId, scopeId });

app.post('/internal/reconcile', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = reconcileInstanceBody.parse(await c.req.json());
  const meta = await stubFor(c.env, body.scopeId).reconcileInstance();
  if (!meta || meta.tenantId !== body.tenantId || meta.scopeId !== body.scopeId) {
    throw new HTTPException(409, {
      message: `no instance of record for scope ${body.scopeId} — cannot reconcile; re-run the full install`,
    });
  }
  return c.json({ tenantId: body.tenantId, scopeId: body.scopeId });
});

/**
 * Upsert per-instance config on the platform's instruction (vertical-auth-detach.md
 * §2.2) — the delivery half of the dashboard's Env tab. Same gate and addressing as
 * provisioning: platform-secret, the BODY's scope id. Idempotent upserts; the DO decides
 * what the keys mean (only declared env-spec keys take effect).
 *
 * It also carries the platform's registration of a vertical's MCP endpoint (#1619):
 * `substrat:resources:<scope>` is not config but that vertical's whole set of RFC 8707
 * resources, which the DO writes into the issuer's resource registry
 * (`src/resources.ts`). A malformed one is a 400, and nothing in the delivery is applied.
 * `substrat:places:<tenant>` (#1670) and `substrat:delegations:<host scope>` (#1824) are the
 * same kind of entry, written into `place_app` and `delegation_grant`.
 */
app.post('/internal/configure', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = configureInstanceBody.parse(await c.req.json());
  if (body.entries.length === 0) return c.json({ applied: 0, enforces: ENFORCES });
  checkSetup(body.scopeId, body.entries, body.installerSetup);
  const issuer = stubFor(c.env, body.scopeId);
  const proof = body.installerSetup;
  const outcome = await issuer.setInstanceConfig(body.entries, proof?.predecessor ?? proof?.principal);
  // Everything else in the delivery is applied. The relay entry was not, and the detail says why:
  // no secret held or one rotated out (the platform rotates and sends it again), or a secret older
  // than the one held (`@substrat-run/contracts`, social-relay.ts; #3275).
  if (outcome?.socialRelayRefused) return problemResponse(c, substratError('conflict', outcome.socialRelayRefused));
  const administratorReady = proof ? !(await issuer.issuerState()).needsSetup : undefined;
  return c.json({ applied: body.entries.length, administratorReady, enforces: ENFORCES });
});

/**
 * Read-only introspection of one instance's issuer DB (§5.4's admin-query RPC) — what the
 * dashboard's Data tab reads, via the control plane's `VerticalClient`. Same gate and
 * addressing as provisioning: platform-secret, the QUERY's scope id (a platform call
 * carries no router assertion). The DO redacts secret-bearing columns before answering,
 * so no credential material ever leaves it. MUST precede the `/internal/*` 501 catch-all.
 */
app.get('/internal/tables', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const scope = scopeId.parse(c.req.query('scopeId'));
  return c.json(await stubFor(c.env, scope).introspectTables());
});

app.get('/internal/tables/:table', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const scope = scopeId.parse(c.req.query('scopeId'));
  const input = readScopeTableInput.parse({
    table: c.req.param('table'),
    limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
    offset: c.req.query('offset') ? Number(c.req.query('offset')) : undefined,
  });
  try {
    return c.json(await stubFor(c.env, scope).introspectTable(input.table, input.limit, input.offset));
  } catch (e) {
    // The DO refuses names outside its live schema; that is an addressing miss (404),
    // not a bad request — the control plane relays the vertical's status verbatim.
    if (e instanceof Error && e.message.startsWith('unknown table')) {
      throw new HTTPException(404, { message: e.message });
    }
    throw e;
  }
});

/**
 * The scope's FULL dump (#590) — the one verb here that deliberately moves instance
 * bytes out, and deliberately UNredacted (see `dump.ts`): a dump exists to rebuild the
 * issuer elsewhere, so the credentials must ride along. The control-plane route in
 * front is the gate, the auditor, and the default masker — same trust line as every
 * other vertical's export. Same addressing as provisioning: the QUERY's scope id.
 * What this buys an auth-server install: retire-with-backup (#493) stops refusing,
 * and a data-carrying `rebindScopeVertical` can move it between lineages.
 */
app.get('/internal/export', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const scope = scopeId.parse(c.req.query('scopeId'));
  return c.json(await stubFor(c.env, scope).exportDump());
});

/**
 * Wipe one instance's storage irreversibly (#590) — the vertical's half of a reap or a
 * carried rebind. The refusals (backup-first, fork-only, directory cleanup) live on the
 * control plane, which calls this BEFORE deleting the directory row, so a crash between
 * the two converges on retry — and `storageStranded` stops appearing for these installs.
 * Same gate and addressing as provisioning: platform-secret, the BODY's scope id.
 */
app.post('/internal/delete-scope', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = z.object({ scopeId }).parse(await c.req.json());
  await stubFor(c.env, body.scopeId).destroyStorage();
  return c.json({ deleted: body.scopeId });
});

/**
 * A PREVIEW's own client (#1704, `src/preview-clients.ts`; the protocol is
 * `@substrat-run/contracts`' `preview-client.ts`). Three verbs, platform-secret gated like
 * every route here and addressed by the BODY's scope id — which must be this tenant's own
 * instance, a check the DO makes against what `/internal/provision` recorded:
 *
 *   - `POST   /internal/preview-client/check` — does the parent app sign in here?
 *   - `POST   /internal/preview-client`       — mint the preview's client; its secret, once.
 *   - `DELETE /internal/preview-client`       — delete the preview's clients, and only those.
 *
 * A deployment built before these existed answers the 501 below, which the control plane
 * reads as "redeploy the auth server" — never as "the parent does not sign in here".
 */
async function answerPreviewCall<T>(c: Context<{ Bindings: Env }>, outcome: Promise<PreviewClientOutcome<T>>, okStatus: 200 | 201) {
  const out = await outcome;
  if (!out.ok) throw new HTTPException(out.status, { message: out.error });
  return c.json(out.value as object, okStatus);
}

app.post(`${PREVIEW_CLIENT_PATH}/check`, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = previewClientCheck.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).checkPreviewClient(body), 200);
});

app.post(PREVIEW_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = previewClientMint.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).mintPreviewClient(body), 201);
});

app.delete(PREVIEW_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = previewClientRetire.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).retirePreviewClients(body), 200);
});

/**
 * An APP's machine client (#3134, `src/app-machine-clients.ts`; the protocol is
 * `@substrat-run/contracts`' `machine-client.ts`). Gated and addressed like the preview routes
 * above, and refused by the DO for any scope that is not this tenant's own instance:
 *
 *   - `POST   /internal/machine-client` — ensure the app's client; its secret only when this
 *     call registered it or rotated it.
 *   - `DELETE /internal/machine-client` — remove the app's client, and only that one.
 *
 * An ensure answers 200 whether or not it registered anything: the body says which. A
 * deployment built before these existed answers the 501 below, as for the preview routes.
 */
app.post(MACHINE_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = machineClientEnsure.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).ensureMachineClient(body), 200);
});

app.patch(MACHINE_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = machineClientPause.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).pauseMachineClient(body), 200);
});

app.delete(MACHINE_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = machineClientRemove.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).removeMachineClient(body), 200);
});

/**
 * A MANAGED tenant's sign-in client (#3202, D-72, #3261, `src/managed-clients.ts`; the protocol
 * is `@substrat-run/contracts`' `managed-client.ts`). Gated and addressed like the routes above,
 * and refused by the DO for any scope that is not this tenant's own instance:
 *
 *   - `POST   /internal/managed-client` — ensure the managed app's client; always its secret.
 *   - `PATCH  /internal/managed-client` — pause it while its app is archived, or resume it.
 *   - `DELETE /internal/managed-client` — remove it, with the app's place and redirect record.
 *
 * A deployment built before these existed answers the 501 below, as for the preview routes.
 */
app.post(MANAGED_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = managedClientEnsure.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).ensureManagedClient(body), 200);
});

app.patch(MANAGED_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = managedClientPause.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).pauseManagedClient(body), 200);
});

app.delete(MANAGED_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = managedClientRemove.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).removeManagedClient(body), 200);
});

/**
 * The STUDIO'S sign-in client for one tenant (D-94, `src/managed-clients.ts`; the protocol is
 * `@substrat-run/contracts`' `managed-client.ts`), so that tenant's people build in the studio with
 * the sign-in they have here. Gated and addressed like the managed tenant's client:
 *
 *   - `POST   /internal/studio-client` — ensure the studio's client for the tenant; always its secret.
 *   - `DELETE /internal/studio-client` — remove it.
 */
app.post(STUDIO_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = studioClientEnsure.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).ensureStudioClient(body), 200);
});

app.delete(STUDIO_CLIENT_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = studioClientRemove.parse(await c.req.json());
  return answerPreviewCall(c, stubFor(c.env, body.scopeId).removeStudioClient(body), 200);
});

/**
 * Every OTHER platform verb (snapshot, restore, rewind …) is honestly unimplemented:
 * a JSON 501 the control plane's error mapping can surface verbatim. This MUST precede the
 * SPA catch-all — an `/internal/*` request that falls through to the SPA returns 200
 * text/html, which the platform's JSON parse turns into an unrecognized throw and the
 * dashboard renders as "internal error" (the 2026-07-25 provisioning incident).
 */
/**
 * The platform's drain over this issuer's intent journal (#3374, decision (e),
 * `src/platform-requests.ts`): the same three routes vertical-host answers for a kernel scope,
 * on the same wire, so the control plane drains an issuer exactly as it drains any app. The
 * pending read, the journal and the settle. Gated by the platform check every route here runs; the DO
 * is addressed by the scope the platform names, and refuses one that is not the instance it
 * recorded (404), so the gate never reaches another issuer's journal.
 *
 * The settle's outcome `event` is accepted and dropped: a kernel scope writes it to its outbox,
 * and this issuer has neither an outbox nor a consumer for it. `route-due` and `retry` stay at the
 * catch-all's 501 — the drain reads a 501 from the first as "nothing to route", and the second
 * re-drives connector intents, which an issuer never writes.
 */
const platformRequestsQuery = z.object({ tenantId, scopeId });
const platformRequestSettleBody = z.object({
  tenantId,
  scopeId,
  id: platformRequestId,
  status: platformRequestStatus,
  result: z.unknown().optional(),
  lastError: z.string().nullable().optional(),
  failure: platformRequestFailure.nullable().optional(),
  event: z.unknown().optional(),
});
const notThisIssuer = (c: Context<{ Bindings: Env }>, scope: string) =>
  refuseStatus(c, 404, `scope ${scope} is not the instance this issuer recorded`);

app.get('/internal/platform-requests', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const q = platformRequestsQuery.parse({ tenantId: c.req.query('tenantId'), scopeId: c.req.query('scopeId') });
  // #3695: the delivery mode the drain tells on its read. A value this issuer does not know is
  // ignored, never refused: the read is the drain's, and the mode is told again on the next one.
  // Shadow, from a control plane from before K-74 retired it, is off.
  const told = toldDeliveryModeOf(c.req.query('broker'));
  const named = environmentName.safeParse(c.req.query('brokerEnvironment'));
  const broker = told ? {
    mode: told,
    ...(named.success ? { environment: named.data } : {}),
    ...(c.req.query('issuerMailBroker') === 'true' ? { issuerMail: true as const } : {}),
  } : undefined;
  const list = await stubFor(c.env, q.scopeId).listPlatformRequests(q.tenantId, q.scopeId, broker);
  if (list === null) return notThisIssuer(c, q.scopeId);
  if (Array.isArray(list)) return c.json(list);
  c.header(ISSUER_MAIL_BROKER_AFTER_HEADER, list.liveAfter || ISSUER_MAIL_BROKER_START);
  return c.json(list.rows);
});

// K-74 (#3695): the delivery mode this issuer holds, for the platform's retirement readiness. A read
// only: the drain's pending read above is what tells the mode, and this must not move it.
app.get(ISSUER_DELIVERY_MODE_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const q = platformRequestsQuery.parse({ tenantId: c.req.query('tenantId'), scopeId: c.req.query('scopeId') });
  const state = await stubFor(c.env, q.scopeId).deliveryModeState(q.tenantId, q.scopeId);
  return state === null ? notThisIssuer(c, q.scopeId) : c.json(state);
});

app.get('/internal/platform-requests/history', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const q = platformRequestsQuery.parse({ tenantId: c.req.query('tenantId'), scopeId: c.req.query('scopeId') });
  const filter = platformRequestFilter.parse({
    kind: c.req.query('kind'),
    status: c.req.query('status'),
    limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
  });
  const rows = await stubFor(c.env, q.scopeId).listPlatformRequestHistory(q.tenantId, q.scopeId, filter);
  return rows === null ? notThisIssuer(c, q.scopeId) : c.json(rows);
});

app.post('/internal/platform-requests/settle', async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = platformRequestSettleBody.parse(await c.req.json());
  const moved = await stubFor(c.env, body.scopeId).settlePlatformRequest(body.tenantId, body.scopeId, body.id, {
    status: body.status,
    result: body.result,
    lastError: body.lastError ?? null,
    failure: body.failure ?? null,
  });
  return moved === null ? notThisIssuer(c, body.scopeId) : c.json({ ok: true });
});

/**
 * Going back to an earlier point (`src/rewind-door.ts`; the protocol is contracts' `issuer-rewind.ts`).
 * The control plane asks, for its staff alone; the issuer judges, and no answer here overrides it.
 * Only its own refusal is a 4xx, which says that nothing was changed. A call that broke off, as the
 * restart breaks one off, may have changed everything: 503, and the control plane asks again.
 */
async function answerRewind<T>(c: Context<{ Bindings: Env }>, outcome: Promise<IssuerRewindOutcome<T>>) {
  const out = await outcome.catch((error: unknown) => {
    log.error('a rewind call broke off', { error });
    throw new HTTPException(503, { message: 'the issuer did not finish its answer: ask what became of it' });
  });
  if (!out.ok) throw new HTTPException(out.status, { message: out.error });
  return c.json(out.value as object);
}

app.get(ISSUER_REWIND_PATH, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const at = issuerRewindAddress.parse({ tenantId: c.req.query('tenantId'), scopeId: c.req.query('scopeId') });
  return answerRewind(c, stubFor(c.env, at.scopeId).rewindState(at));
});
app.post(`${ISSUER_REWIND_PATH}/check`, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = issuerRewindCheck.parse(await c.req.json());
  return answerRewind(c, stubFor(c.env, body.scopeId).rewindCheck(body));
});
app.post(`${ISSUER_REWIND_PATH}/point`, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = issuerPointTake.parse(await c.req.json());
  return answerRewind(c, stubFor(c.env, body.scopeId).rewindPoint(body));
});
app.post(`${ISSUER_REWIND_PATH}/start`, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = issuerRewindStart.parse(await c.req.json());
  return answerRewind(c, stubFor(c.env, body.scopeId).rewindStart(body));
});
app.post(`${ISSUER_REWIND_PATH}/settle`, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = issuerRewindSettle.parse(await c.req.json());
  return answerRewind(c, stubFor(c.env, body.scopeId).rewindSettle(body));
});
app.post(`${ISSUER_REWIND_PATH}/end-everything`, async (c) => {
  assertPlatform(c.env, c.req.raw);
  const body = issuerRewindEnd.parse(await c.req.json());
  return answerRewind(c, stubFor(c.env, body.scopeId).rewindEnd(body));
});

app.all('/internal/*', (c) =>
  refuseStatus(c, 501, `auth-server does not implement ${c.req.method} ${new URL(c.req.url).pathname}`),
);

/**
 * The hosted pages, drawn inside the install's page template when it has one (#3350,
 * `src/page-template.ts`). Without one — and on `?builtin=0`, the way back in — they are exactly
 * the built-in page the catch-all serves. Nothing here can stop the page being served: an issuer
 * that does not answer, or a template that fails to render, is logged and the built-in page goes
 * out instead.
 *
 * The issuer reads the template and this request's variables; the RENDER happens here, so a
 * template that spends its whole budget costs this request and never the issuer's other callers.
 */
async function hostedPage(c: Context<{ Bindings: Env }>): Promise<Response> {
  const url = new URL(c.req.url);
  if (url.searchParams.get('builtin') === '0') return serveAsset(url);
  let answer: PageTemplateAnswer;
  try {
    const headers = new Headers({ [PAGE_PATH_HEADER]: url.pathname });
    for (const name of ['cookie', 'accept-language']) {
      const value = c.req.header(name);
      if (value) headers.set(name, value);
    }
    const res = await issuerFor(c.env, c.req.raw).fetch(new Request(`${url.origin}/__page-template${url.search}`, { headers }));
    if (!res.ok) throw new Error(`the issuer answered ${res.status}`);
    answer = (await res.json()) as PageTemplateAnswer;
  } catch (e) {
    log.error('page template: could not read it, serving the built-in page', { path: url.pathname, error: e });
    return serveAsset(url);
  }
  if (!answer.template) return serveAsset(url);
  const page = templatedPage(answer.template, answer.variables, answer.imageOrigins, indexHtml());
  if ('error' in page) {
    log.error('page template: render failed, serving the built-in page', {
      path: url.pathname,
      screen: answer.variables.prompt.screen.name,
      error: page.error,
    });
    return serveAsset(url);
  }
  return new Response(page.html, { headers: page.headers });
}

for (const path of TEMPLATED_PATHS) app.get(path, hostedPage);

// Serve the inlined admin SPA for everything else. MUST come last so the routes above win.
app.all('*', (c) => serveAsset(new URL(c.req.url)));

app.onError((err, c) => {
  const status = err instanceof HTTPException ? err.status : err instanceof Error && err.message.includes(ISSUER_CLOSED) ? 503 : 400;
  return c.json({ error: err instanceof Error ? err.message : String(err) }, status);
});

export default app;
