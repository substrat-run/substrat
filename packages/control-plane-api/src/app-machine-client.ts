import {
  MACHINE_CLIENT_CONFIG_KEY,
  issuerScopesOfManifestJson,
  type AppMachineClientOutcome,
  type MachineClientDelivery,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { changeClients, deliverSettings, followBinding, whileNotMoving, type ScopeMark, type ScopeMarks } from './sign-in-record.js';
import { recordedIssuerOf, scopeIssuerOf, type ScopeIssuer } from './studio-sign-in.js';
import { runningVersionOf } from './platform-scope-stores.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * An app's MACHINE client, registered at install from its declaration (#3134, part 2).
 *
 * The app declares the issuer scopes it needs (`substrat.issuerScopes`, carried on its version's
 * manifest). The team auth-server registers, converges and removes one client per app (part 1,
 * `demos/auth-server/src/app-machine-clients.ts`). This is the half that decides WHERE and WHAT,
 * from nothing the caller says:
 *
 *   - **What**: the declaration of the version the app RUNS, read from the registry. A caller cannot
 *     name a scope, so it cannot ask for more than the app's own version declares. The issuer then
 *     grants only what is inside its operator's `MACHINE_SCOPES` ceiling, and names the rest.
 *   - **Where**: the issuer the platform recorded for the app's sign-in (K-67, written when it
 *     delivered `substrat:auth`), and only an active auth-server of the app's OWN tenant. Never its
 *     manager's (D-72) and never another team's, so a declaration never reaches an issuer whose
 *     people are not the team's.
 *   - **Delivery**: to the app alone, through its own `/internal/configure`, under
 *     `substrat:machine`: the same store its `substrat:auth` client secret is kept in. No answer
 *     of this module carries the secret, and no error quotes one.
 *
 * ## The secret, once
 *
 * The issuer answers a secret only when the call registered the client or rotated it. So a repeat
 * (a re-run install, the Apps list's reconcile) converges the scopes and the name, answers the same
 * client, and delivers nothing: the secret the app holds stays. A registration whose delivery did
 * not land would leave a client whose secret nobody holds, and a later ensure could not repair it,
 * so the client is removed again and the error says so; the next settle registers it afresh. A
 * ROTATION whose delivery did not land keeps its client (the accounts it provisioned belong to its
 * id), and the error says to rotate again.
 */

export interface AppMachineClientDeps {
  admin: Pick<
    ScopeHost['admin'],
    'getTenant' | 'listVerticals' | 'resolveHostname' | 'getScopeRecord' | 'scopeSignIn' | 'verticalServing' | 'versionManifest' | ScopeMarks
  >;
  actor: PlatformActorId;
  /** `MOVE_WAIT_MS` unless given (`whileNotMoving`). */
  moveWaitMs?: number;
  /** The deployment serving a scope, or undefined when none is bound. */
  resolveVerticalForScope: (scope: Scope) => Promise<VerticalClient | undefined>;
}

/** The app's scope, active and the tenant's own; a 404 for anything else, before anything is reached. */
async function activeAppScope(deps: AppMachineClientDeps, tenantId: TenantId, appScopeId: ScopeId): Promise<Scope> {
  const tenant = await deps.admin.getTenant(deps.actor, tenantId);
  if (!tenant || tenant.status !== 'active') throw new ControlPlaneError(404, `no active tenant ${tenantId}`);
  const scope = await deps.admin.getScopeRecord(deps.actor, tenantId, appScopeId);
  if (!scope || scope.status !== 'active') throw new ControlPlaneError(404, `no active scope ${appScopeId} in tenant ${tenantId}`);
  return scope;
}

/**
 * The issuer scopes the version the app RUNS declares. Empty only for a manifest that is present and
 * declares none (a rollback to such a version removes the client, rightly), or for a scope that runs
 * no vertical at all. Every state in which the declaration cannot be known refuses (503), so that
 * nothing at the issuer changes: the running version cannot be determined, it has no stored manifest,
 * or the manifest is not a JSON object.
 */
async function declaredScopesOf(deps: AppMachineClientDeps, app: Scope): Promise<string[]> {
  if (!app.vertical) return [];
  const unknown = (why: string) =>
    new ControlPlaneError(503, `the issuer scopes scope ${app.id} declares could not be read (${why}); its machine client was left as it is`);
  const { versionId } = await runningVersionOf(deps.admin, deps.actor, app);
  if (!versionId) throw unknown('the version it runs could not be determined');
  const manifest = await deps.admin.versionManifest(deps.actor, app.vertical, versionId);
  if (!manifest) throw unknown(`version ${versionId} has no stored manifest`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifest);
  } catch {
    throw unknown(`the manifest of version ${versionId} does not parse`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw unknown(`the manifest of version ${versionId} is no object`);
  const declared = issuerScopesOfManifestJson(manifest);
  // #3134 part 4: a version pushed before the registry carried a copy of its issuer scopes was never
  // held to the promote's acknowledgement for them, so its declaration is not trusted to widen a
  // client. Unknown, like an unreadable manifest: the client stays as it is until it is pushed again.
  const registry = (parsed as { registry?: { issuerScopes?: unknown } }).registry;
  if (declared.length > 0 && !Array.isArray(registry?.issuerScopes)) {
    throw unknown(`version ${versionId} declares issuer scopes with no copy in its permission registry, so no promote acknowledged them; push it again with a current CLI`);
  }
  return declared;
}

/**
 * What a refused delivery is quoted as: its status alone. An app's error text, or the body it
 * answered, could echo the entry it refused, and that entry holds the secret.
 */
const refusalOf = (e: unknown): string =>
  e instanceof ControlPlaneError ? `the app answered ${e.status}` : 'the app could not be reached';

/** Converge the app's machine client on what its running version declares, and deliver a new secret. */
export async function settleAppMachineClient(
  deps: AppMachineClientDeps,
  tenantId: TenantId,
  appScopeId: ScopeId,
  opts: { rotate?: boolean } = {},
): Promise<AppMachineClientOutcome> {
  const app = await activeAppScope(deps, tenantId, appScopeId);
  // Read BEFORE anything at the issuer: "cannot tell what it declares" refuses, and is never "declares
  // nothing", which would remove a live client and register a new id, with a new secret, on the next pass.
  const declared = await declaredScopesOf(deps, app);

  let at;
  try {
    at = await scopeIssuerOf(deps, tenantId, appScopeId, { ownTenantOnly: true });
  } catch (e) {
    // The tenant and the scope were found active above, so a 404 here is "no issuer of its own".
    if (e instanceof ControlPlaneError && e.status === 404) {
      if (opts.rotate) throw new ControlPlaneError(409, `scope ${appScopeId} has no machine client to rotate: it signs in at no auth-server of its own team`);
      return {
        status: 'none',
        reason: declared.length > 0
          ? `the app declares issuer scopes (${declared.join(', ')}) but signs in at no auth-server of its own team, so no machine client is registered`
          : 'the app signs in at no auth-server of its own team',
      };
    }
    throw e;
  }

  if (declared.length === 0) {
    if (opts.rotate) throw new ControlPlaneError(409, `scope ${appScopeId} declares no issuer scopes, so it has no machine client to rotate`);
    const { removed } = await atIssuer(deps, at, (issuer) => issuer.removeMachineClient({ tenantId: at.tenantId, scopeId: at.scopeId, appScopeId }));
    if (removed) await clearDelivery(deps, app);
    return { status: 'removed', issuerScopeId: at.scopeId, clientId: removed };
  }

  // The app's deployment is found BEFORE the client is registered, so an app with none leaves no client behind.
  const appClient = await deps.resolveVerticalForScope(app);
  if (!appClient) throw new ControlPlaneError(503, `scope ${appScopeId} has no deployment bound, so its machine client could not be delivered`);

  // A rotation always ends in a delivery, and the old secret is gone once the issuer has answered: so the app is
  // marked first, and one being moved is refused with nothing changed. Any other settle mostly delivers nothing.
  return opts.rotate
    ? whileNotMoving(deps, tenantId, appScopeId, (mark) => ensureAndDeliver({ ...deps, under: mark }, app, appClient, at, declared, true))
    : ensureAndDeliver(deps, app, appClient, at, declared, false);
}

/** One change to the clients of the auth-server the app signs in at. */
const atIssuer = <T>(deps: AppMachineClientDeps, at: ScopeIssuer, change: (issuer: VerticalClient) => Promise<T>): Promise<T> =>
  changeClients(deps, at.tenantId, at.scopeId, at.clientAt, change);

/** Register the client, or re-scope or rotate it, and deliver a new secret to the app. */
async function ensureAndDeliver(
  deps: AppMachineClientDeps & { under?: ScopeMark | null },
  app: Scope,
  appClient: VerticalClient,
  at: ScopeIssuer,
  declared: string[],
  rotate: boolean,
): Promise<AppMachineClientOutcome> {
  const { tenantId, id: appScopeId } = app;
  const ensured = await atIssuer(deps, at, (issuer) =>
    issuer.ensureMachineClient({
      tenantId: at.tenantId,
      scopeId: at.scopeId,
      appScopeId,
      clientName: app.name,
      scopes: declared,
      ...(rotate ? { rotate: true } : {}),
    }));
  const answer = { status: 'ensured' as const, issuerScopeId: at.scopeId, clientId: ensured.clientId, scopes: ensured.scopes, withheld: ensured.withheld };
  if (!ensured.clientSecret) {
    if (rotate) throw new ControlPlaneError(502, `the auth server answered a rotation of scope ${appScopeId}'s machine client with no secret`);
    return { ...answer, delivered: false };
  }

  const delivery: MachineClientDelivery = { issuer: at.issuer, clientId: ensured.clientId, clientSecret: ensured.clientSecret, scopes: ensured.scopes };
  try {
    await deliverMachineClient(deps, app, appClient, JSON.stringify(delivery));
  } catch (e) {
    if (rotate) {
      throw new ControlPlaneError(502, `the machine client of scope ${appScopeId} was given a new secret that did not reach the app (${refusalOf(e)}); its old secret no longer works — rotate again`);
    }
    // Registered by this call and never held by anyone: take it back, so the next settle registers anew.
    const undone = await atIssuer(deps, at, (issuer) => issuer.removeMachineClient({ tenantId: at.tenantId, scopeId: at.scopeId, appScopeId })).then(() => true, () => false);
    throw new ControlPlaneError(502, undone
      ? `the machine client of scope ${appScopeId} could not be delivered to the app (${refusalOf(e)}); it was removed again, so settling it again registers a new one`
      : `the machine client of scope ${appScopeId} could not be delivered to the app (${refusalOf(e)}), nor removed again; rotate it to deliver a secret`);
  }
  return { ...answer, delivered: true };
}

/**
 * Remove the app's machine client at one auth-server the caller NAMES: the one an app left on an
 * Identity change, or the one it signed in at when it is deleted. The named scope must be an active
 * auth-server of the same tenant; the app's scope must be the tenant's, in any state, since a delete
 * archives it first. The issuer itself removes only the client it recorded for this app.
 */
export async function removeAppMachineClient(
  deps: AppMachineClientDeps,
  tenantId: TenantId,
  appScopeId: ScopeId,
  issuerScopeId: ScopeId,
): Promise<{ removed: string | null }> {
  const { admin, actor } = deps;
  const tenant = await admin.getTenant(actor, tenantId);
  if (!tenant) throw new ControlPlaneError(404, `no tenant ${tenantId}`);
  const app = await admin.getScopeRecord(actor, tenantId, appScopeId);
  if (!app) throw new ControlPlaneError(404, `no scope ${appScopeId} in tenant ${tenantId}`);
  const issuer = await admin.getScopeRecord(actor, tenantId, issuerScopeId);
  const issuerSlugs = new Set((await admin.listVerticals(actor)).filter((v) => v.provides?.includes('oidc-issuer')).map((v) => v.slug));
  if (!issuer || issuer.status !== 'active' || !issuer.vertical || !issuerSlugs.has(issuer.vertical)) {
    throw new ControlPlaneError(404, `scope ${issuerScopeId} is no active auth-server of tenant ${tenantId}`);
  }
  const client = await deps.resolveVerticalForScope(issuer);
  if (!client) throw new ControlPlaneError(503, `the auth-server scope ${issuerScopeId} has no deployment bound`);
  const { removed } = await changeClients(deps, tenantId, issuerScopeId, followBinding(deps, issuer, client, deps.resolveVerticalForScope), (now) =>
    now.removeMachineClient({ tenantId, scopeId: issuerScopeId, appScopeId }));
  if (removed && app.status === 'active') await clearDelivery(deps, app);
  return { removed };
}

/**
 * Clear the app's `substrat:machine` entry, best-effort: the client it named is already gone at the
 * issuer, so a credential left behind opens nothing.
 */
async function clearDelivery(deps: AppMachineClientDeps, app: Scope): Promise<void> {
  const client = await deps.resolveVerticalForScope(app).catch(() => undefined);
  if (client) await deliverMachineClient(deps, app, client, '').catch(() => undefined);
}

/** Deliver the app's `substrat:machine` entry, where the app runs now. */
function deliverMachineClient(deps: AppMachineClientDeps & { under?: ScopeMark | null }, app: Scope, client: VerticalClient, value: string): Promise<void> {
  const at = followBinding(deps, app, client, deps.resolveVerticalForScope);
  const entries = [{ key: MACHINE_CLIENT_CONFIG_KEY, value }];
  return deliverSettings(deps, app.tenantId, app.id, entries, async (deadlineMs, mark) =>
    (await at(mark)).configureInstance({ tenantId: app.tenantId, scopeId: app.id, entries }, { deadlineMs: deadlineMs() }));
}

/**
 * Whether the version the app runs may hold a machine client: it declares issuer scopes, or what it
 * declares cannot be read (which is never taken to mean "none"). An app known to declare none has no
 * client at any issuer once it was settled, so a suspend or a resume of it reaches no issuer.
 */
export async function mayHoldMachineClient(deps: AppMachineClientDeps, app: Scope): Promise<boolean> {
  try {
    return (await declaredScopesOf(deps, app)).length > 0;
  } catch {
    return true;
  }
}

/**
 * The app was suspended, or is live again (unsuspended, or restored after an archive while suspended):
 * pause its machine client, or resume it, at the issuer the platform recorded for its sign-in (#3134).
 * Called AFTER the transition, so a suspend never waits on an auth-server; the caller answers a throw
 * as "it happened, repeat to finish the client". The issuer keeps the client, its id and its secret,
 * and gives back on resume what `disabled` was before the pause, so this never deletes, re-registers
 * or turns on a client an operator turned off. Repeating either is a no-op at the issuer.
 *
 * Null when the app's recorded sign-in is at no auth-server of its own team, or the platform records no
 * sign-in per scope: then it has no machine client. An own-team auth-server that is recorded but not
 * reachable now (it, or the team, is not active) is a 503, never "no client".
 */
export async function pauseAppMachineClient(
  deps: AppMachineClientDeps & { admin: Pick<ScopeHost['admin'], 'listHostnames'> },
  tenantId: TenantId,
  appScopeId: ScopeId,
  paused: boolean,
): Promise<{ issuerScopeId: ScopeId; clientId: string | null } | null> {
  const { admin, actor } = deps;
  // "No machine client" is said only of an app whose recorded sign-in is at no auth-server of its own
  // team, or of a platform that records no sign-in per scope (a settle reads the same record, so it
  // could not have registered one). The binding is read whatever its state: the router's
  // `resolveHostname` hides a suspended auth-server or team, which here must be raised, so the caller
  // answers 502 and the request is repeated, never taken for "no client".
  if (!admin.scopeSignIn) return null;
  const app = await admin.getScopeRecord(actor, tenantId, appScopeId);
  if (!app) throw new ControlPlaneError(404, `no scope ${appScopeId} in tenant ${tenantId}`);
  const recorded = await recordedIssuerOf(admin, actor, app);
  if (!recorded) return null;
  const hostname = new URL(recorded).hostname;
  const issuerSlugs = (await admin.listVerticals(actor)).filter((v) => v.provides?.includes('oidc-issuer')).map((v) => v.slug);
  let own: { scopeId: ScopeId } | undefined;
  for (const verticalSlug of issuerSlugs) {
    own ??= (await admin.listHostnames(actor, { tenantId, verticalSlug })).find((b) => b.hostname.toLowerCase() === hostname);
  }
  if (!own) return null;
  let at;
  try {
    at = await scopeIssuerOf(deps, tenantId, appScopeId, { ownTenantOnly: true, admitSuspended: true });
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 404) {
      throw new ControlPlaneError(503, `the auth-server scope ${own.scopeId} that holds the machine client of scope ${appScopeId} is not reachable now (it, or its team, is not active)`);
    }
    throw e;
  }
  const { clientId } = await atIssuer(deps, at, (issuer) => issuer.pauseMachineClient({ tenantId: at.tenantId, scopeId: at.scopeId, appScopeId, paused }));
  return { issuerScopeId: at.scopeId, clientId };
}

/** One install a promote settled, and what the settle did. */
export interface PromotedMachineClient {
  tenantId: TenantId;
  scopeId: ScopeId;
  outcome: AppMachineClientOutcome;
}

/**
 * After a promote, or a rollback (a promote of an earlier version), whose version moved the declared
 * issuer scopes (#3134, part 4): settle the machine client of every install now running it, in the
 * same request, so a narrowing is taken from the client at the promote itself rather than on the
 * next Apps-list pass. A widening was acknowledged at the promote (the scopes are in the registry
 * the permission digest covers), and is granted here within the issuer's ceiling.
 *
 * Nothing at any issuer is reached when the declaration did not move, or for an install that does
 * not run `toVersionId` (another major's script, a scope pinned elsewhere). A version stored with
 * issuer scopes and no registry copy (pushed before part 4) settles no install: each is reported,
 * by `declaredScopesOf`'s refusal, and its client stays as it is. What the channel ran
 * before that cannot be read is not taken to declare the same: the installs are settled. Each install
 * is its own settle: one that fails is reported and the rest go on. A failure is quoted in this
 * module's own words only, never an issuer's or an app's text.
 */
export async function settleMachineClientsAfterPromote(
  deps: AppMachineClientDeps,
  installs: readonly Scope[],
  move: { slug: string; fromVersionId: string | null; toVersionId: string },
): Promise<{ settled: PromotedMachineClient[]; failed: Array<{ tenantId: TenantId; scopeId: ScopeId; detail: string }> }> {
  const settled: PromotedMachineClient[] = [];
  const failed: Array<{ tenantId: TenantId; scopeId: ScopeId; detail: string }> = [];
  const to = issuerScopesOfManifestJson(await deps.admin.versionManifest(deps.actor, move.slug, move.toVersionId));
  const fromJson = move.fromVersionId ? await deps.admin.versionManifest(deps.actor, move.slug, move.fromVersionId) : null;
  if (fromJson) {
    const from = issuerScopesOfManifestJson(fromJson);
    if (from.length === to.length && from.every((s) => to.includes(s))) return { settled, failed };
  }
  for (const install of installs) {
    if (install.status !== 'active' || install.vertical !== move.slug) continue;
    try {
      const { versionId } = await runningVersionOf(deps.admin, deps.actor, install);
      if (versionId !== move.toVersionId) continue;
      settled.push({ tenantId: install.tenantId, scopeId: install.id, outcome: await settleAppMachineClient(deps, install.tenantId, install.id) });
    } catch (e) {
      failed.push({
        tenantId: install.tenantId,
        scopeId: install.id,
        // A 503 is a declaration that cannot be known, which the Apps list cannot settle either.
        detail: `the machine client of install ${install.id} could not be settled${e instanceof ControlPlaneError ? `: ${e.message}` : ''}` +
          (e instanceof ControlPlaneError && e.status === 503 ? '' : '; the Apps list settles it again'),
      });
    }
  }
  return { settled, failed };
}
