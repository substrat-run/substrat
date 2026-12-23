import {
  DELEGATIONS_CONFIG_PREFIX,
  delegationGrants,
  MAX_DELEGATED_PERMISSIONS,
  OWN_KEYS,
  scopeId as scopeIdSchema,
  type DelegationGrant,
  type ManifestDelegation,
  type ScopeId,
} from '@substrat-run/contracts';
import { samePeerVertical } from '@substrat-run/kernel';
import { ControlPlaneError, type TenantNarrowedControlPlane } from './authority.js';
import { discoverTeamIssuers, issuerFor } from './mcp-resources.js';
import type { DashboardAppRow } from './module.js';
import { PLACES_RECONCILE_EVERY_MS, PlacesReconcileGate } from './places.js';

/**
 * Delivering an app's delegation grants to the team auth-server it signs in with (#3161).
 *
 * A vertical's module manifests may declare `delegations`: which OTHER vertical of the tenant
 * may act for a person signed in here, with which of this vertical's keys, on which channels.
 * A plugin taking its people from a master app is the shape: the plugin declares the master.
 * The issuer only lets an actor exchange a person's token for one addressed to the host when
 * it holds a grant for that pair, and only the platform may give it one. The dashboard is the
 * party that knows every fact a grant needs: which version each app runs, which app of the team
 * a declared slug names, and which issuer each of them signs in with. So it delivers them.
 *
 * ## The delivery
 *
 * One entry per HOST app through the issuer's `/internal/configure`, platform-gated and
 * tenant-narrowed like every other delivery (vocabulary in `@substrat-run/contracts`'
 * `delegations.ts`, the issuer's half in `demos/auth-server/src/delegations.ts`):
 *
 *     substrat:delegations:<host app scope id>  =  [{ "actor": "<actor app scope id>", … }]
 *
 * The value is the host's WHOLE set, so a repeat is a no-op and a grant the host no longer
 * declares is revoked by the next delivery. `""` revokes all of them.
 *
 * ## What a declared slug becomes
 *
 * The app of that vertical in the SAME team, found by the peer rule (`samePeerVertical`: the
 * bare slug and this tenant's pinned `<tenant>/<slug>`, an exact spelling first), and signing
 * in at the SAME team auth-server as the host. Anything else is skipped and logged once per
 * isolate, never guessed: no install, several (which one a person meant is not this file's
 * call), or one on another issuer, where the exchange could never happen anyway. An app on an
 * issuer that is not one of the team's auth-servers gets no grant at all.
 *
 * ## When
 *
 *   - **Install, retry, delete, an Identity change, a promote or a version bind made here**:
 *     the whole team's set again, after the response (`syncDelegationsIn` in `worker.ts`). One
 *     pass, because each of them can change a host's set: its own running version, its issuer,
 *     or whether an actor it names resolves.
 *   - **Delete of a host**: cleared at its issuer beside the MCP un-registration, since a
 *     deleted app is no longer in the list a pass walks.
 *   - **Everything else**: the Apps list's pass (`DelegationsReconcileGate`), every few minutes
 *     per team. A version promoted by the CLI or a deploy workflow reaches the issuer that way.
 *
 * Each is best-effort, as the MCP registration is: a missing grant costs a refused exchange,
 * never a sign-in, and the next pass delivers it.
 *
 * ## The one unknown
 *
 * The declaration is read from the RUNNING version (what the serving script runs, else the bound
 * one, else `prod`: `runningVersionReader`). A version whose stored manifest does not say
 * (`null`, pushed before the field was carried) is left alone: nothing is delivered for it, so a grant from elsewhere is not revoked by a guess.
 */

/** A declared actor that is not a grant, and why. */
export type DelegationSkip =
  | { actor: string; reason: 'not-installed' }
  /** D-89 (row 14): a delegation through a contract (`actor` is the contract) that no live install is bound here for. */
  | { actor: string; reason: 'not-bound' }
  | { actor: string; reason: 'ambiguous'; scopeIds: string[] }
  | { actor: string; reason: 'other-issuer'; scopeId: string }
  | { actor: string; reason: 'duplicate'; scopeId: string };

/**
 * A host's grants from its declaration, resolved against the team's apps. Pure.
 *
 * `issuerOfApp` holds the team auth-server each app signs in at, or null for none of them;
 * an app it does not hold signs in at none.
 */
export function delegationGrantsFor(input: {
  declared: readonly ManifestDelegation[];
  hostIssuerScopeId: string;
  apps: readonly DashboardAppRow[];
  tenantSlug: string | null;
  issuerOfApp: ReadonlyMap<string, string | null>;
  /**
   * D-89 (row 14): the installs bound to this host for contracts, as the directory records them
   * (`contractBindingsTo`). A delegation naming a contract is a grant to each live one bound for it.
   */
  boundTo?: readonly { callerScopeId: string; contracts: readonly string[] }[];
  /**
   * D-89 (row 14 step 3-2): the delegations the host's offers imply (`offerDelegations`, served by
   * `/flow`). Each is granted like a delegation naming its contract, but only to a bound install whose
   * running version uses the contract as the person (`personUsesOf`): an install using it as the app
   * acts for nobody. An offer no such install is bound for is no finding, so it is never a skip.
   */
  offered?: readonly ManifestDelegation[];
  /** D-89: per bound install, the contracts its running version uses as the person. Absent ⇒ none. */
  personUsesOf?: ReadonlyMap<string, ReadonlySet<string>>;
}): { grants: DelegationGrant[]; skipped: DelegationSkip[] } {
  const live = input.apps.filter((a) => a.status === 'active');
  const grants: DelegationGrant[] = [];
  const skipped: DelegationSkip[] = [];
  const grant = (d: ManifestDelegation, actor: string) =>
    grants.push({
      actor: scopeIdSchema.parse(actor),
      // #3360: the person's own keys are delivered as the form they are, never spread into a list.
      permissions: d.permissions === OWN_KEYS ? OWN_KEYS : [...d.permissions],
      ...(d.channels ? { channels: [...d.channels] } : {}),
    });
  // One install bound for two contracts the host delegates through gets one grant holding both
  // entries' keys, as two modules naming one actor give one registry row (`delegationRowsOf` in
  // contracts' `deploy.ts`): each entry consents to its own keys. Only on the same channels and in
  // the same form, for the reason the registry refuses the rest: a grant carries one channel set
  // for all its keys, and `own` beside a list would hand the actor keys only the list consented to.
  const sameChannels = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
    JSON.stringify([...(a ?? ['mcp'])].sort()) === JSON.stringify([...(b ?? ['mcp'])].sort());
  const sameKeys = (a: DelegationGrant['permissions'], b: ManifestDelegation['permissions']) =>
    a === OWN_KEYS || b === OWN_KEYS ? a === b : JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
  const merged = (g: DelegationGrant, d: ManifestDelegation): DelegationGrant | null => {
    if (!sameChannels(g.channels, d.channels)) {
      // The same keys on other channels: both entries consented to every key on its own channels, so
      // the one grant carries them on both. Different keys would hand each set to the other's channels.
      if (!sameKeys(g.permissions, d.permissions)) return null;
      const channels = [...new Set([...(g.channels ?? ['mcp']), ...(d.channels ?? ['mcp'])])].sort();
      return { ...g, channels: channels as DelegationGrant['channels'] };
    }
    if (g.permissions === OWN_KEYS || d.permissions === OWN_KEYS) return g.permissions === d.permissions ? g : null;
    const keys = [...new Set([...g.permissions, ...d.permissions])];
    return keys.length > MAX_DELEGATED_PERMISSIONS ? null : { ...g, permissions: keys as DelegationGrant['permissions'] };
  };
  const entries = [
    ...input.declared.map((d) => ({ d, offered: false })),
    ...(input.offered ?? []).filter((d) => d.contract !== undefined).map((d) => ({ d, offered: true })),
  ];
  for (const { d, offered } of entries) {
    if (d.contract !== undefined) {
      // The installs a tenant bound here for the contract: the host names no app, the binding does.
      const bound = (input.boundTo ?? [])
        .filter((b) => b.contracts.includes(d.contract!))
        .map((b) => b.callerScopeId)
        .filter((id) => live.some((a) => a.app_scope_id === id))
        // An offer's keys reach only an install that uses the contract as the person.
        .filter((id) => !offered || (input.personUsesOf?.get(id)?.has(d.contract!) ?? false))
        .sort();
      if (bound.length === 0 && !offered) skipped.push({ actor: d.contract, reason: 'not-bound' });
      for (const actor of bound) {
        if ((input.issuerOfApp.get(actor) ?? null) !== input.hostIssuerScopeId) {
          skipped.push({ actor: d.contract, reason: 'other-issuer', scopeId: actor });
        } else if (grants.some((g) => g.actor === actor)) {
          const at = grants.findIndex((g) => g.actor === actor);
          const both = merged(grants[at]!, d);
          if (both) grants[at] = both;
          else skipped.push({ actor: d.contract, reason: 'duplicate', scopeId: actor });
        } else {
          grant(d, actor);
        }
      }
      continue;
    }
    const named = d.actor!;
    const matches = live.filter((a) => samePeerVertical(a.vertical_slug, named, input.tenantSlug));
    const exact = matches.filter((a) => a.vertical_slug === named);
    const chosen = exact.length > 0 ? exact : matches;
    if (chosen.length === 0) {
      skipped.push({ actor: named, reason: 'not-installed' });
      continue;
    }
    if (chosen.length > 1) {
      skipped.push({ actor: named, reason: 'ambiguous', scopeIds: chosen.map((a) => a.app_scope_id).sort() });
      continue;
    }
    const actor = chosen[0]!.app_scope_id;
    if ((input.issuerOfApp.get(actor) ?? null) !== input.hostIssuerScopeId) {
      skipped.push({ actor: named, reason: 'other-issuer', scopeId: actor });
      continue;
    }
    // Two spellings of one vertical (`todo`, `acme/todo`) reach one app; the issuer refuses a
    // set naming an actor twice, so the first declaration stands.
    if (grants.some((g) => g.actor === actor)) {
      skipped.push({ actor: named, reason: 'duplicate', scopeId: actor });
      continue;
    }
    grant(d, actor);
  }
  return { grants, skipped };
}

type DelegationsControlPlane = Pick<TenantNarrowedControlPlane, 'configureInstance'>;

/** Deliver a host's whole set to one issuer; `[]` revokes every grant it held there. */
export async function deliverAppDelegations(
  cp: DelegationsControlPlane,
  input: { hostScopeId: ScopeId; issuerScopeId: ScopeId; grants: readonly DelegationGrant[] },
): Promise<void> {
  const grants = delegationGrants.parse(input.grants);
  await cp.configureInstance(input.issuerScopeId, [
    { key: `${DELEGATIONS_CONFIG_PREFIX}${input.hostScopeId}`, value: grants.length > 0 ? JSON.stringify(grants) : '' },
  ]);
}

/** Revoke every grant a host holds at one issuer. */
export function clearAppDelegations(
  cp: DelegationsControlPlane,
  input: { hostScopeId: ScopeId; issuerScopeId: ScopeId },
): Promise<void> {
  return deliverAppDelegations(cp, { ...input, grants: [] });
}

/**
 * The declaration of an app's RUNNING version, as {@link runningVersionReader} resolves it. `null`
 * when there is no running version or its stored manifest does not say. Reads are shared across
 * one pass, per vertical and per version.
 */
export function runningDelegationsReader(
  cp: Pick<TenantNarrowedControlPlane, 'boundVersionId' | 'listChannels' | 'releaseNotice' | 'versionDelegations'>,
  running: (app: DashboardAppRow) => Promise<string | null> = runningVersionReader(cp),
): (app: DashboardAppRow) => Promise<ManifestDelegation[] | null> {
  return perVersion(running, (slug, version) => cp.versionDelegations(slug, version));
}

/**
 * D-89 (row 14 step 3-2): what an app's RUNNING version says about a call made for a person through a
 * contract (`versionPersonCalls`), resolved as {@link runningDelegationsReader} resolves the version.
 * Pass both readers one `running`, so a pass asks which version an app runs once.
 */
export function runningPersonCallsReader(
  cp: Pick<TenantNarrowedControlPlane, 'boundVersionId' | 'listChannels' | 'releaseNotice' | 'versionPersonCalls'>,
  running: (app: DashboardAppRow) => Promise<string | null> = runningVersionReader(cp),
): (app: DashboardAppRow) => Promise<PersonCalls | null> {
  return perVersion(running, (slug, version) => cp.versionPersonCalls(slug, version));
}

/** What a version says about a call made for a person through a contract (`versionPersonCalls`). */
export interface PersonCalls {
  offered: ManifestDelegation[];
  personUses: string[];
}

/**
 * The version an app RUNS, shared across one pass: what its serving script runs, as the release notice
 * names it, else the one it is bound to, else the one `prod` serves. The serving script comes first
 * because a rollback within a major moves it back and leaves the scope's pointer ahead of it, and a pass
 * reading the pointer would deliver what the app no longer runs. A plane that predates the notice, or a
 * notice naming no version, falls back to the pointer as before.
 */
export function runningVersionReader(
  cp: Pick<TenantNarrowedControlPlane, 'boundVersionId' | 'listChannels' | 'releaseNotice'>,
): (app: DashboardAppRow) => Promise<string | null> {
  const prodOf = new Map<string, Promise<string | null>>();
  const runningOf = new Map<string, Promise<string | null>>();
  return (app) => {
    let running = runningOf.get(app.app_scope_id);
    if (!running) {
      running = (async () => {
        // A failed read throws, as below: it must not be taken for "runs the pointer".
        const serving = (await cp.releaseNotice(scopeIdSchema.parse(app.app_scope_id)))?.running?.versionId;
        if (serving) return serving;
        // Strict: a failed read must not be taken for "follows prod".
        const bound = await cp.boundVersionId(scopeIdSchema.parse(app.app_scope_id), { strict: true });
        // Before the prod read is started: one nobody awaits would reject unhandled.
        if (bound) return bound;
        const slug = app.vertical_slug;
        let prod = prodOf.get(slug);
        if (!prod) {
          // A failed read throws into the pass's catch, which then delivers nothing: read as "no
          // version", it would revoke what the app is granted. A vertical the team cannot see has none.
          prod = cp.listChannels(slug, 'throw').then(
            (chs) => chs.find((ch) => ch.channel === 'prod')?.versionId ?? null,
            (e: unknown) => {
              if (e instanceof ControlPlaneError && e.status === 404) return null;
              throw e;
            },
          );
          prodOf.set(slug, prod);
        }
        return await prod;
      })();
      runningOf.set(app.app_scope_id, running);
    }
    return running;
  };
}

function perVersion<T>(
  running: (app: DashboardAppRow) => Promise<string | null>,
  read: (slug: string, version: string) => Promise<T | null>,
): (app: DashboardAppRow) => Promise<T | null> {
  const readOf = new Map<string, Promise<T | null>>();
  return async (app) => {
    const version = await running(app);
    if (!version) return null;
    const key = `${app.vertical_slug}@${version}`;
    let value = readOf.get(key);
    if (!value) {
      value = read(app.vertical_slug, version);
      readOf.set(key, value);
    }
    return value;
  };
}

/** One host's outcome in a pass, for a caller that logs it and a test that pins it. */
export interface DelegationsOutcome {
  hostScopeId: string;
  /** The team auth-server it signs in at, or null for none of them. */
  issuerScopeId: string | null;
  /** Null when its running version's declaration is not known: nothing was delivered. */
  grants: DelegationGrant[] | null;
  skipped: DelegationSkip[];
  /** It declares delegations, but signs in at no team auth-server, so it was granted none. */
  noTeamIssuer: boolean;
  /** Its declaration could not be read; nothing was delivered. */
  readFailed: string | null;
  /** Issuers the set (its own) or `""` (every other) landed at. */
  delivered: string[];
  failed: Array<{ issuerScopeId: string; reason: string }>;
}

export interface DelegationsReconcile {
  /** Non-empty when the pass delivered nothing, because these could not be read. */
  unreadable: string[];
  outcomes: DelegationsOutcome[];
}

/** Did a pass deliver everything it meant to? One that did not must run again. */
export function delegationsConverged(result: DelegationsReconcile): boolean {
  return result.unreadable.length === 0 && result.outcomes.every((o) => o.readFailed === null && o.failed.length === 0);
}

/**
 * The Apps list's gate for the pass, per team per isolate, like the places gate: again when the
 * first page changed, and every few minutes otherwise, which is how a version promoted outside
 * the dashboard reaches the issuer. A pass delivers every set again: a memo of what was sent
 * would be this isolate's alone, and another isolate's delivery could leave it wrong.
 */
export const delegationsReconcile = new PlacesReconcileGate<DelegationsReconcile>(
  PLACES_RECONCILE_EVERY_MS,
  Date.now,
  delegationsConverged,
);

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Converge every app of a team onto its grants: the running version's set at the team
 * auth-server it signs in at, and `""` at every other team auth-server. An app whose
 * declaration is not known is left alone everywhere. Each delivery settles on its own.
 *
 * Nothing is delivered when any auth-server's origins or any app's stored identity cannot be
 * read: an app would then read as signing in elsewhere, and a grant it holds would be revoked
 * by a failed read rather than by a change.
 */
export async function reconcileDelegations(deps: {
  apps: readonly DashboardAppRow[];
  isIssuer: (app: DashboardAppRow) => boolean;
  /** The issuer the app's stored `substrat:auth` names, or null for none. */
  issuerOf: (appScopeId: string) => Promise<string | null>;
  declaredOf: (app: DashboardAppRow) => Promise<ManifestDelegation[] | null>;
  /** D-89 (row 14): the installs bound to a host for contracts. Asked only of a host that delegates through one. */
  boundTo?: (hostScopeId: ScopeId) => Promise<readonly { callerScopeId: string; contracts: readonly string[] }[]>;
  /**
   * D-89 (row 14 step 3-2): what an app's running version says about a call made for a person through
   * a contract: a host's offers, and a bound install's uses as the person. Absent ⇒ no offer grants.
   */
  personCallsOf?: (app: DashboardAppRow) => Promise<PersonCalls | null>;
  /** The tenant's directory slug, so a pinned `<slug>/<vertical>` install answers its bare name. */
  tenantSlug: string | null;
  controlPlane: Pick<TenantNarrowedControlPlane, 'listHostnames' | 'configureInstance'>;
}): Promise<DelegationsReconcile> {
  const { issuers, unresolved } = await discoverTeamIssuers(deps.apps, deps.isIssuer, deps.controlPlane);
  if (unresolved.length > 0) return { unreadable: unresolved, outcomes: [] };
  const hosts = deps.apps.filter((a) => a.status === 'active' && !deps.isIssuer(a));
  const issuerOfApp = new Map<string, string | null>();
  const unreadable: string[] = [];
  await Promise.all(
    hosts.map(async (a) => {
      try {
        issuerOfApp.set(a.app_scope_id, issuerFor(await deps.issuerOf(a.app_scope_id), issuers)?.scopeId ?? null);
      } catch {
        unreadable.push(a.app_scope_id);
      }
    }),
  );
  if (unreadable.length > 0) return { unreadable: unreadable.sort(), outcomes: [] };

  const outcomes = await Promise.all(
    hosts.map(async (app): Promise<DelegationsOutcome> => {
      const hostScopeId = scopeIdSchema.parse(app.app_scope_id);
      const issuerScopeId = issuerOfApp.get(app.app_scope_id) ?? null;
      const outcome: DelegationsOutcome = {
        hostScopeId,
        issuerScopeId,
        grants: null,
        skipped: [],
        noTeamIssuer: false,
        readFailed: null,
        delivered: [],
        failed: [],
      };
      let declared: ManifestDelegation[] | null;
      try {
        declared = await deps.declaredOf(app);
      } catch (e) {
        outcome.readFailed = reasonOf(e);
        return outcome;
      }
      if (declared === null) return outcome;
      let boundTo: readonly { callerScopeId: string; contracts: readonly string[] }[] = [];
      let offered: ManifestDelegation[] = [];
      const personUsesOf = new Map<string, ReadonlySet<string>>();
      try {
        // Delivering without any of these would revoke the grants they made: deliver nothing this pass.
        if (issuerScopeId && deps.personCallsOf) offered = (await deps.personCallsOf(app))?.offered ?? [];
        if (issuerScopeId && deps.boundTo && [...declared, ...offered].some((d) => d.contract !== undefined)) {
          boundTo = await deps.boundTo(hostScopeId);
        }
        const offeredContracts = new Set(offered.flatMap((d) => (d.contract !== undefined ? [d.contract] : [])));
        const callers = deps.apps.filter(
          (a) => a.status === 'active' && boundTo.some((b) => b.callerScopeId === a.app_scope_id && b.contracts.some((c) => offeredContracts.has(c))),
        );
        await Promise.all(
          callers.map(async (a) => {
            // A caller the team cannot read (an unlisted app of another owner) says nothing: it gets no
            // offer's keys, and the host's other grants still converge. Any other failure stops the pass.
            const read = await deps.personCallsOf!(a).catch((e: unknown) => {
              if (e instanceof ControlPlaneError && e.status === 404) return null;
              throw e;
            });
            personUsesOf.set(a.app_scope_id, new Set(read?.personUses ?? []));
          }),
        );
      } catch (e) {
        outcome.readFailed = reasonOf(e);
        return outcome;
      }
      const computed = issuerScopeId
        ? delegationGrantsFor({
            declared,
            hostIssuerScopeId: issuerScopeId,
            apps: deps.apps,
            tenantSlug: deps.tenantSlug,
            issuerOfApp,
            boundTo,
            offered,
            personUsesOf,
          })
        : { grants: [], skipped: [] };
      outcome.grants = computed.grants;
      outcome.skipped = computed.skipped;
      outcome.noTeamIssuer = !issuerScopeId && declared.length > 0;
      await Promise.all(
        issuers.map(async (i) => {
          try {
            await deliverAppDelegations(deps.controlPlane, {
              hostScopeId,
              issuerScopeId: i.scopeId,
              grants: i.scopeId === issuerScopeId ? computed.grants : [],
            });
            outcome.delivered.push(i.scopeId);
          } catch (e) {
            outcome.failed.push({ issuerScopeId: i.scopeId, reason: reasonOf(e) });
          }
        }),
      );
      return outcome;
    }),
  );
  return { unreadable: [], outcomes };
}

/** Skip lines already logged in this isolate: a declaration does not change between passes. */
const loggedSkips = new Set<string>();

/**
 * Log what a pass left undone (every time: it is retried) and every declared actor it could
 * not resolve (once per isolate: it is a fact about the team, not a fault). Returns the
 * unsettled outcomes.
 */
export function logDelegations(
  tenantId: string,
  result: DelegationsReconcile,
  log: (message: string, detail: string) => void = console.error,
  seen: Set<string> = loggedSkips,
): DelegationsOutcome[] {
  for (const o of result.outcomes) {
    if (o.noTeamIssuer) {
      const key = `${tenantId}|${o.hostScopeId}|no-team-issuer`;
      if (!seen.has(key)) {
        seen.add(key);
        log(
          'dashboard: delegations not delivered: the app does not sign in at a team auth-server',
          JSON.stringify({ tenant: tenantId, host: o.hostScopeId }),
        );
      }
    }
    for (const s of o.skipped) {
      const detail = JSON.stringify({ tenant: tenantId, host: o.hostScopeId, ...s });
      if (seen.has(detail)) continue;
      seen.add(detail);
      log('dashboard: delegation actor skipped', detail);
    }
  }
  const unsettled = result.outcomes.filter((o) => o.readFailed !== null || o.failed.length > 0);
  if (result.unreadable.length > 0 || unsettled.length > 0) {
    log(
      'dashboard: delegation reconcile left deliveries undone',
      JSON.stringify({ tenant: tenantId, unreadable: result.unreadable, unsettled }),
    );
  }
  return unsettled;
}
