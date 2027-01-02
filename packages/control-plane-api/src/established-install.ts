/**
 * Whether a scope's install may be provisioned again. An app's `/internal/provision` records an owner seat
 * when it holds none for the scope, which is right for a first install and wrong for a scope that is
 * already in use: its record is owed, not to be made anew.
 *
 * The directory's status tells the two apart. A scope is activated only once a provision has answered, and
 * nothing sets it back, so `provisioning` is a first install, or a retry of one whose answer was lost: the
 * app is asked nothing, and the install is completed only for its initiator, or by staff. In any other status
 * the app is asked for the scope's owner seat first: with no owner of record the install is not run.
 *
 * An app may answer that it keeps no owner seat (501), so nobody can say who owns the scope. That passes
 * only for an issuer app, whose provision seats nobody, and there only for staff or the person who started
 * the install. A platform pass that meets such a scope of any other app, already active, has nothing left to
 * provision and is told so.
 */
import { usesInstallerSetup, type AdminLogEntry, type PlatformActorId, type PrincipalId, type ScopeId, type ScopeStatus, type TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { HostAdmin } from '@substrat-run/kernel';
import type { Principal } from './auth.js';
import { memberFor } from './owner-naming.js';
import type { VerticalClient } from './vertical-client.js';

/** Who is asking for the provision: a request's credential, or one of the platform's own passes. */
export type ProvisionAsker = { kind: 'request'; principal: Principal } | { kind: 'pass' };

export type EstablishedInstall =
  | { go: true }
  /** Not run, and why, in the words to answer with. */
  | { go: false; refused: string }
  /** A pass with nothing left to provision: the app is not called, and `note` says so on the receipt. */
  | { go: false; settled: true; note: string };

export interface EstablishedScope {
  tenantId: TenantId;
  scopeId: ScopeId;
  status: ScopeStatus | undefined;
  /** The app the directory records the scope for. */
  app: string | null | undefined;
  /** The app the caller provisions it as. */
  intended: string;
  createdAt: string | undefined;
}

/** How far from the scope's `createdAt` its own `provisionScope` row can be stamped. */
const CREATION_ROW_WINDOW_MS = 5 * 60_000;

/**
 * `vertical` is the client the provision would be sent to, which for a scope in use is the deployment that
 * scope runs on. A client error other than "keeps no owner seat" (501) is thrown, so a seat that cannot be
 * read is never taken for one that is there.
 */
export async function establishedInstall(
  vertical: Pick<VerticalClient, 'ownerSeat'>,
  scope: EstablishedScope,
  asker: ProvisionAsker,
  deps: { admin: Pick<HostAdmin, 'listVerticals' | 'auditLog' | 'resolveIdentity'>; actor: PlatformActorId },
): Promise<EstablishedInstall> {
  if (scope.status === 'provisioning') return unfinishedInstall(scope, asker, deps);
  try {
    if ((await vertical.ownerSeat(scope.tenantId, scope.scopeId)).state !== 'unknown') return { go: true };
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 501) return seatlessInstall(scope, asker, deps);
    throw e;
  }
  return {
    go: false,
    refused:
      `scope ${scope.scopeId} is already in use and the app holds no owner of record for it, so the install was ` +
      'not run. Do not run it again: platform staff need to read the scope\'s owner seat and restore its sign-in ' +
      'records where the app is served.',
  };
}

type InstallDeps = Parameters<typeof establishedInstall>[3];

/**
 * An install the platform or the studio started records no person. A pass completes any such install, and one
 * whose row is gone; a team credential made for nobody completes only what the same actor started.
 */
async function unfinishedInstall(scope: EstablishedScope, asker: ProvisionAsker, deps: InstallDeps): Promise<EstablishedInstall> {
  if (asker.kind === 'request' && asker.principal.kind === 'staff') return { go: true };
  const created = await creationRow(scope, deps);
  if (!created?.onBehalfOf) {
    if (asker.kind === 'pass') return { go: true };
    const { principal } = asker;
    if (created && principal.kind === 'tenant' && !principal.onBehalfOf && created.actor === principal.actor) return { go: true };
  }
  return starterOnly(created?.onBehalfOf?.principal, scope, asker, deps);
}

async function seatlessInstall(scope: EstablishedScope, asker: ProvisionAsker, deps: InstallDeps): Promise<EstablishedInstall> {
  const { admin, actor } = deps;
  const app = (await admin.listVerticals(actor)).find((v) => v.slug === scope.app);
  if (!app || !usesInstallerSetup(app.slug, app.provides, app.envSpec)) {
    if (asker.kind === 'pass' && scope.status === 'active' && scope.app === scope.intended) {
      return {
        go: false,
        settled: true,
        note: 'the scope is already active and its app keeps no owner seat, so it was not provisioned again',
      };
    }
    return {
      go: false,
      refused:
        `scope ${scope.scopeId} is already in use and this app cannot say who owns it, so its install is not run ` +
        'again. Push a build of the app that keeps an owner seat, then run it again.',
    };
  }
  if (asker.kind === 'request' && asker.principal.kind === 'staff') return { go: true };
  return starterOnly((await creationRow(scope, deps))?.onBehalfOf?.principal, scope, asker, deps);
}

/**
 * The row written when the scope was created, which names who started it. A restore writes a `provisionScope`
 * row too and the log is pruned, so the oldest row left counts only if it dates from the creation.
 */
async function creationRow(scope: EstablishedScope, { admin, actor }: InstallDeps): Promise<AdminLogEntry | undefined> {
  const [first] = await admin.auditLog(actor, {
    tenantId: scope.tenantId,
    scopeId: scope.scopeId,
    action: 'provisionScope',
    order: 'asc',
    limit: 1,
  });
  const fromCreation =
    first && scope.createdAt && Math.abs(Date.parse(first.at) - Date.parse(scope.createdAt)) <= CREATION_ROW_WINDOW_MS;
  return fromCreation ? first : undefined;
}

async function starterOnly(
  starter: PrincipalId | undefined,
  scope: EstablishedScope,
  asker: ProvisionAsker,
  { admin }: InstallDeps,
): Promise<EstablishedInstall> {
  if (starter && asker.kind === 'request' && (await memberFor(asker.principal, scope.tenantId, admin)) === starter) {
    return { go: true };
  }
  return {
    go: false,
    refused: starter
      ? 'only the person who started this install, or platform staff, can run it again: ask them.'
      : 'who started this install is not on record, so only platform staff can run it again: ask platform staff.',
  };
}
