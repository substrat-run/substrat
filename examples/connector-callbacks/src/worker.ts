/**
 * The fixture's worker entry, written by hand: the generated entry mounts no `connectors` module yet
 * (apps/docs/connectors/your-own.md), so without this one `/internal/connector-probe` and `/internal/connector-call`
 * answer 501 once pushed and neither connector can store a connection or run `handle`. It is the shape `substrat entry`
 * emitted, plus `connectors` handed to `mountPlatformSurface`. The platform entry stays in front of it.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  scopeId,
  substratError,
  tenantId,
  type EntityRef,
  type PermissionsInput,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  CloudflareScopeHost,
  defineScopeDO,
  defineScopeSweeperDO,
  SCOPE_SWEEPER_NAME,
  type ScopeSweeperDo,
} from '@substrat-run/adapter-cloudflare';
import type { ScopeStub } from '@substrat-run/kernel';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import {
  invocationLog,
  kickFlags,
  mountOperations,
  mountPlatformSurface,
  problemResponse,
  readRoutedNode,
  refuse,
  refuseStatus,
  RouterAssertionError,
} from '@substrat-run/vertical-host';
import { IdentityDO, workerDoor } from '@substrat-run/vertical-host/worker-door';
import { MODULES, ROLES, permissions } from './provision.js';
import { fixtureOperations } from '../spec/model.js';
import { connectors } from './connectors.js';
import { mountRoutes } from './routes.js';

/** The scope class: the kernel, the published modules and this app, on one database per scope. */
export const ScopeDO = defineScopeDO(MODULES, {}, { permissions });

/** The tenant's identity directory. Re-exported: workerd reads a class from the entry's exports. */
export { IdentityDO };

/** The deployment's own timer (#461): runs each provisioned scope's due work. */
export const SweeperDO = defineScopeSweeperDO<Env>({
  versionId: (env) => env.SUBSTRAT_VERSION_ID ?? null,
  intervalMs: 120_000,
  host: hostFor,
});

/** The bindings this entry runs with. Exported for the routes module, which is written against it. */
export interface Env {
  /** Injected at deploy (#1242); absent locally. */
  SUBSTRAT_VERSION_ID?: string;
  SCOPE: DurableObjectNamespace;
  SWEEPER: DurableObjectNamespace;
  AUTH: DurableObjectNamespace<IdentityDO>;
  /** Local `wrangler dev` only: fall back to DEV_NODE when no router asserted a node. */
  ALLOW_DEV_NODE?: string;
  ROUTER_SECRET?: string;
  PLATFORM_SECRET?: string;
}

interface Node {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/** What the routes this app declares are handed (#3523): the same door the declared operations go through. */
export interface EntryRoutes {
  /** Sign-in and the caller: their scope, their files, the scope's settings, a call to another app as them. */
  readonly door: typeof door;
  /** The caller's scope stub, flagged as the declared operations' stubs are. 401 for nobody. */
  readonly stub: typeof stub;
  /** The routed (tenant, scope), from the router's verified assertion. */
  readonly nodeFor: typeof nodeFor;
  /** Give a person the bootstrap shapes the provision module declares on a record, now rather than never. */
  readonly grantDeclaredShape: typeof grantDeclaredShape;
}

/** An address for an un-routed local request, never an identity. Only under ALLOW_DEV_NODE. */
const DEV_NODE: Node = {
  tenantId: tenantId.parse('01JZ00000000000000000DEV01'),
  scopeId: scopeId.parse('01JZ00000000000000000DEV02'),
};

const OWNER_ROLE_KEY = 'operator';

/** The routed (tenant, scope): from a verified router assertion, or the dev node. */
function nodeFor(req: Request, env: Env): Node {
  let routed;
  try {
    routed = readRoutedNode(req.headers, { expectedSecret: env.ROUTER_SECRET, allowUnsigned: env.ALLOW_DEV_NODE === 'true' });
  } catch (e) {
    if (e instanceof RouterAssertionError) throw new HTTPException(400, { message: e.message });
    throw e;
  }
  if (routed) return { tenantId: routed.tenantId, scopeId: routed.scopeId };
  if (env.ALLOW_DEV_NODE === 'true') return DEV_NODE;
  throw new HTTPException(503, { message: 'no scope was asserted for this request (missing router assertion)' });
}

/** The host every route, the sweeper and the platform surface build. Exported for a workerd suite. */
export function hostFor(env: Env): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, attachmentExtractors: defaultAttachmentExtractors(), permissions });
  for (const m of MODULES) host.registerModule(m);
  return host;
}

function sweeper(env: Env): DurableObjectStub & ScopeSweeperDo {
  return env.SWEEPER.get(env.SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as DurableObjectStub & ScopeSweeperDo;
}

const door = workerDoor<Env>({
  directory: (env, node) => env.AUTH.get(env.AUTH.idFromName(node.tenantId)),
  nodeFor,
  hostFor,
  envSpec: [],
});

/** The caller's scope stub, flagged so a committed intent or export is drained in seconds. 401 if nobody. */
function stub(c: Context<{ Bindings: Env }>): Promise<ScopeStub> {
  return door.scope(c, { ...kickFlags((name, value) => c.header(name, value)) });
}

/** The provision module's declaration, read as the type every app's satisfies. */
const DECLARED: PermissionsInput = permissions;

/**
 * Give `principal` every shape the provision module declares `bootstrap` with a table holder on
 * `entity`'s type (#2071), for a record a route has just linked to them, each as the reconcile
 * treats it. The platform's reconcile tops a holder up but gives a shape to nobody who does not
 * hold it yet, so without this a person linked after the shapes were first reconciled would never
 * hold them. Only those declared shapes, only on that type, and only for a signed-in caller: a
 * route gives nothing else this way.
 */
async function grantDeclaredShape(c: Context<{ Bindings: Env }>, entity: EntityRef, principal: PrincipalId): Promise<void> {
  await door.scope(c);
  const shapes = (DECLARED.entityGrants ?? []).filter((s) => s.bootstrap && typeof s.holder === 'object' && s.entityType === entity.entityType);
  if (shapes.length === 0) throw substratError('forbidden', `no bootstrap shape with a table holder is declared for '${entity.entityType}'`);
  const host = hostFor(c.env);
  const { scopeId } = nodeFor(c.req.raw, c.env);
  for (const shape of shapes) await host.grantEntityShapeLocal(scopeId, principal, entity, shape.permissions);
}

const app = new Hono<{ Bindings: Env }>();

// FIRST: Hono composes in registration order, so a route above this line would go unlogged.
app.use(
  '*',
  invocationLog<Env>({
    routerSecret: (env) => env.ROUTER_SECRET,
    allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',
  }),
);

door.mount(app);

app.onError((err, c) => problemResponse(c, err));
// The app's own routes: behind the door, ahead of the declared operations and the catch-alls.
mountRoutes(app, { door, stub, nodeFor, grantDeclaredShape });
mountOperations(app, fixtureOperations, stub, { docs: { modules: permissions.modules }, reads: true });

mountPlatformSurface<Env>(app, {
  platformSecret: (env) => env.PLATFORM_SECRET,
  hostFor,
  connectors,
  roles: ROLES,
  ownerRoleKey: OWNER_ROLE_KEY,
  ...door.platform,
  onProvision: async (env, b) => {
    const seat = await door.platform.onProvision(env, b);
    await sweeper(env).noteScope(b.tenantId, b.scopeId);
    return seat;
  },
  onDeleteScope: async (env, s, tenantId) => {
    await door.platform.onDeleteScope(env, s, tenantId);
    await sweeper(env).forgetScope(s);
  },
});

// Any other platform verb is unimplemented: a 501, never a 200 fallback the platform would misread.
app.all('/internal/*', (c) => refuseStatus(c, 501, `not implemented: ${c.req.method} ${new URL(c.req.url).pathname}`));
app.all('*', (c) => refuse(c, 'not_found', `unknown route: ${new URL(c.req.url).pathname}`));

export default app;
