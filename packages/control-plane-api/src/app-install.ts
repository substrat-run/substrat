/**
 * `@substrat-run/control-plane-api/app-install` (#4599): installing an app and moving an install to
 * its current prod version, as one sequence for the two places that do it — the dashboard, for a
 * team's pages, and this control plane, for a person's CLI sign-in (`app-install-routes.ts`). Both
 * make every call through a `TenantPlane`, the plane as one tenant reaches it, so each step meets the
 * refusals that tenant meets wherever it is asked from: a paused payment, a blocked app, a second
 * install of an app's home scope, a contract that does not fit.
 *
 * What stays with each caller is what is its own: the dashboard records the install on the team's
 * app row and its steps, and delivers an Identity choice; the control plane answers the CLI.
 */
import {
  bareSlug,
  declarableEntitlementKey,
  parseHostname,
  substratError,
  type BindAcknowledgement,
  type PeopleMasterBinding,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isBoundPeerTarget, isPeerInstanceOf } from '@substrat-run/kernel';
import { offeredHostsOf, oneInstallChoice, refusalText, type ContractBindingChoice } from './contract-binding.js';
import type { HostnameBindingRow, TenantPlane } from './tenant-plane.js';

export * from './tenant-plane.js';

// Keep the scope resumable until the publisher ships a version that can confirm setup.
export class UnsupportedIssuerVersion extends Error {}

/** What an install on the plane needs: the app, the names it goes by, and who owns it. */
export interface PlaneInstallInput {
  /** The dashboard requires explicit administrator confirmation for this install. */
  issuer?: boolean | undefined;
  /** The version whose settings the CLI install validated before provisioning. */
  expectedProdVersionId?: string;
  /** An active, unbound home already completed provisioning and activation. */
  resumeBinding?: boolean;
  /** An earlier attempt provisioned the instance and the scope is active: the provision call is not made again. */
  alreadyProvisioned?: boolean;
  /** The new install's scope id, minted by the caller. */
  appScopeId: ScopeId;
  /** The registry id of the app it runs. */
  verticalSlug: string;
  name: string;
  /** The entitlements the install grants the tenant; derived from the slug when none are declared. */
  appEntitlements?: string[];
  /** The domain the default hostname is minted under; `substrat.run` when absent. */
  baseDomain?: string;
  /** The team's handle, suffixed into the default hostname (`callout-sesamy`). */
  teamHandle?: string;
  /** The tenant's display name, for a tenant the shared directory has no row for yet. */
  tenantName?: string;
  /** The declared settings filled in for this install (#426), delivered with the provision. */
  appConfig?: Array<{ key: string; value: string; secret: boolean }>;
  /** The principal the install is owned by: the installer's own. */
  owner: PrincipalId;
  /** The installer's issuer-verified address (#3723), which the owner seat is reserved for. Never one taken from input. */
  ownerEmail?: string;
}

/**
 * The surfaces a vertical DECLARES (package.json `substrat.surfaces` → the registry), read from the
 * plane's catalog; `[]` when it declares none, is not in the catalog, or the read fails — the historic
 * single-surface default. The catalog method may be absent on a test seam, hence the guard.
 */
export async function declaredSurfacesOn(cp: TenantPlane, verticalSlug: string): Promise<Array<{ name: string; label: string }>> {
  if (typeof cp.listCatalog !== 'function') return [];
  const catalog = await cp.listCatalog().catch(() => []);
  return catalog.find((v) => v.slug === verticalSlug)?.surfaces ?? [];
}

/**
 * An install's config, narrowed to the DECLARED spec (#426): the spec is the allow-list, and it also
 * carries the secret flag the authoring store needs — the caller never gets to say what is or isn't a
 * secret. An empty value is no value.
 */
export function appConfigOf(
  envSpec: ReadonlyArray<{ key: string; secret?: boolean | undefined }>,
  config: Record<string, string> | undefined,
): Array<{ key: string; value: string; secret: boolean }> {
  return envSpec
    .filter((s) => (config?.[s.key] ?? '') !== '')
    .map((s) => ({ key: s.key, value: config![s.key]!, secret: s.secret === true }));
}

/**
 * The entitlement set an install grants the installing tenant: the first DECLARED
 * (non-empty) set wins, else the vertical's slug — the manifest contract's documented
 * default ("absent ⇒ derive from `entitlementKey`", whose convention is the slug).
 *
 * The derivation must treat an EMPTY list as undeclared (#443): a pushed vertical
 * whose registry row carries no `entitlements` used to resolve to `[]`, which defeated
 * every `?? [slug]` fallback downstream — so the installing tenant held ZERO
 * entitlements and the vertical's own gate failed closed on its very first operation.
 *
 * The fallback takes the slug's BARE last segment (#691). A builder-pushed vertical's
 * registry slug is workspace-prefixed (`t-0wv2mwk4j5/crm-eff`, api.ts `registerVertical`),
 * but `manifest.entitlementKey` is `/^[a-z0-9-]+$/` — a slash is not a legal key, so the
 * prefixed form is a value the thing it claims to derive from can never equal. Granting it
 * plants a mismatch that stays dormant until the first projection flips the scope to strict
 * enforcement, then denies every gated operation. De-prefixing is retroactive: it repairs
 * already-pushed verticals on their next install without a re-push.
 *
 * A declared set is taken as given (#2388): the caller has already reduced it to what the vertical
 * may declare. The shared plane's catalog does that for a pushed vertical (a manager's plan SKUs
 * included), and `installSpecFor` does it for the deployment's own registry.
 */
export function installEntitlements(
  verticalSlug: string,
  ...declared: Array<readonly string[] | undefined>
): string[] {
  for (const set of declared) if (set && set.length > 0) return [...set];
  // The slug fallback is judged like any declared key, so a reserved slug requests nothing (as the grant paths).
  return declarableEntitlementKey(verticalSlug, bareSlug(verticalSlug)) ? [bareSlug(verticalSlug)] : [];
}

/** A URL-safe slug from an app or team name. */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'app'
  );
}

/**
 * The install sequence (#424), in order. Step rows are keyed by these names and
 * rendered in this order (`seq` = index). 'provision' and 'identity' only exist in
 * connected mode (they are vertical round-trips); a step that never ran has no row.
 * 'people' (K-63) is appended rather than placed, so no stored row's `seq` moves; it has a
 * row only for an app that takes its people from another. 'contracts' (app-contracts §6) is
 * appended after it for the same reason, and has a row only for an app that uses a contract.
 */
export const INSTALL_STEPS = ['directory', 'provision', 'activate', 'hostname', 'identity', 'people', 'contracts'] as const;

export type InstallStepName = (typeof INSTALL_STEPS)[number];

/** Run `fn` as one recorded install step: running → done, or failed with the error verbatim. */
export type RunInstallStep = <T>(step: InstallStepName, fn: () => Promise<T>) => Promise<T>;

/** The default when no recorder is threaded (older callers, tests): run the stage unrecorded. */
export const unrecorded: RunInstallStep = (_step, fn) => fn();

/** What the platform effect reports back: the bound hostname + the vertical's provision result. */
export interface ProvisionOutcome {
  hostname: string | null;
  /** Non-secret first-run facts from the vertical's provision response (#426); connected mode only. */
  provisionResult?: Record<string, string>;
  /** #3723: the vertical answered that the owner seat is reserved for the address the install named. */
  ownerAddressReserved?: true;
}

/**
 * Why an install of a dependent bound no master (K-63), worded for the app's install record: what
 * the tenant does next. Null when there is nothing to say.
 */
export function peopleBindingProblem(binding: PeopleMasterBinding): string | null {
  switch (binding.outcome) {
    case 'not-installed':
      return `this app takes its people from '${binding.master}', which this team has not installed; ` +
        `nobody can sign in to it until '${binding.master}' is installed and chosen under this app's peers`;
    case 'ambiguous':
      return `this app takes its people from '${binding.master}', which this team has ${binding.candidates.length} installs of; ` +
        `choose the one it takes its people from under this app's peers`;
    case 'bound-unavailable':
      return `this app takes its people from an install of '${binding.master}' that is no longer active; ` +
        `choose another under this app's peers`;
    default:
      return null;
  }
}

/**
 * The install's `people` step (K-63): bind a dependent to its master, through the control plane,
 * which reads the version and the tenant's installs. An app that takes no one's people records
 * no step. A dependent that bound nothing records a FAILED step naming what to do, and the install
 * still completes, as an exhausted hostname ladder does: the app is installed, the tenant's choice
 * is what is missing, and the peers panel is where it is made. A control plane that could not be
 * reached is recorded the same way: until a binding is made the person question resolves by slug,
 * as every install did before this step. One that has no such route records nothing. `chosen` is
 * the master install the person picked, for a team with several.
 */
export async function bindPeopleMasterStep(
  cp: TenantPlane,
  appScopeId: ScopeId,
  step: RunInstallStep,
  chosen?: ScopeId,
): Promise<void> {
  let binding: PeopleMasterBinding;
  try {
    // A refused choice (409: not a live install of the master) is a failed step like any other.
    binding = await cp.bindPeopleMaster(appScopeId, chosen);
  } catch (e) {
    // A control plane that predates the route answers 404 (the scope itself exists by now), and
    // one with no directory 501: it binds nothing, which says nothing about this app, so no row.
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return;
    await step('people', () => Promise.reject(e)).catch(() => {});
    return;
  }
  if (binding.outcome === 'no-master' || binding.outcome === 'no-version') return;
  const problem = peopleBindingProblem(binding);
  await step('people', async () => {
    if (problem) throw new Error(problem);
  }).catch(() => {});
}

/**
 * The install's `contracts` step (app-contracts §6): bind the uses its version declares, through the
 * control plane, which plans them against the tenant's active installs and writes one peer binding per
 * offering app (a plugin's one, to its host). An app that uses no contract records no step, nor does
 * a control plane without the route (404, 501). A refusal records a FAILED step carrying the control
 * plane's words, and the install still completes, as the people step's does: the install route
 * refused, before anything was made, what the plan refused then, so this one is something that moved
 * since, or a resume, and the app's peers panel is where the binding is made. Another install's optional
 * use the install form said this install is bound for, and that was not bound (`hostUses`), fails it too.
 */
export async function bindContractsStep(
  cp: TenantPlane,
  appScopeId: ScopeId,
  step: RunInstallStep,
  choice?: ContractBindingChoice,
): Promise<void> {
  let answer: Awaited<ReturnType<TenantPlane['bindContracts']>>;
  try {
    answer = await cp.bindContracts(appScopeId, choice);
  } catch (e) {
    // 404 is only a route or a scope that is not there: a refused target is a 409 (`binding_unavailable`).
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return;
    await step('contracts', () => Promise.reject(e)).catch(() => {});
    return;
  }
  // D-89: a host use the install form promised and the write did not bind (`left`, `failed`) fails the
  // step by name, whatever the install's own uses came to, so the admin learns which wait on a peers panel.
  const unbound = (answer.hostUses ?? []).filter((u) => u.outcome !== 'bound');
  if (answer.outcome === 'no-uses' && unbound.length === 0) return;
  await step('contracts', async () => {
    if (unbound.length > 0) {
      throw new Error(
        `not bound, choose on each app's peers panel: ${unbound.map((u) => `${u.contract} for ${u.scopeId} (${u.outcome}${u.reason ? `: ${u.reason}` : ''})`).join('; ')}`,
      );
    }
  }).catch(() => {});
}

/**
 * The surface that a scope's CLEAN default hostname fronts. A vertical that declares an
 * `app` surface keeps it there (the historic default); one that declares surfaces but no
 * `app` puts its FIRST declared surface on the clean URL; one that declares none falls
 * back to `app`. Every other declared surface is bound to its own `<base>-<surface>`
 * hostname alongside.
 */
export function primarySurface(surfaces: Array<{ name: string; label: string }>): string {
  return surfaces.find((s) => s.name === 'app')?.name ?? surfaces[0]?.name ?? 'app';
}

/**
 * Bind a hostname for every DECLARED surface (K-26) other than the primary that has no
 * active binding yet — `<base>-<surface>.<suffix>` off the app's chosen label, active and
 * canonical for its surface. Idempotent (the primary and anything in `alreadyBound` are
 * skipped) and best-effort per surface (a collision on one never blocks the rest), so it is
 * safe to run at install AND on every update. `bind` carries the mode: the tenant-narrowed
 * control plane when connected, `host.admin` when embedded.
 */
export async function bindDeclaredSurfaces(opts: {
  base: string;
  suffix: string;
  surfaces: Array<{ name: string; label: string }>;
  primary: string;
  alreadyBound: Set<string>;
  bind: (hostname: string, surface: string) => Promise<void>;
}): Promise<void> {
  for (const s of opts.surfaces) {
    if (s.name === opts.primary || opts.alreadyBound.has(s.name)) continue;
    try {
      await opts.bind(`${opts.base}-${s.name}.${opts.suffix}`, s.name);
    } catch {
      // Collision or transient on a secondary surface — skip it.
    }
  }
}

/**
 * CONNECTED mode: provision through the shared control plane, tenant-narrowed —
 * the production path (dashboard.md §6). Mirrors the operator console's proven
 * create-instance sequence (apps/console/src/lib/create-instance.ts): a directory
 * row (`provisionScope`), the vertical instance (`provisionInstance` → the vertical
 * grants entitlements + assigns the owner its role), its version, activation, then a bound
 * default hostname the router resolves. An app with no promoted version has none to bind:
 * the router dispatches on a static `VERTICAL_<slug>` binding, which needs no version.
 */
export async function provisionOnPlane(
  cp: TenantPlane,
  input: PlaneInstallInput,
  step: RunInstallStep = unrecorded,
  resume = false,
): Promise<ProvisionOutcome> {
  const nameSlug = slugify(input.name);
  const scopeTail = input.appScopeId.toLowerCase().slice(-6);
  // The SCOPE slug must be UNIQUE within the tenant. Suffixing the scope id keeps two apps
  // with the same name — or a fresh attempt after one left an orphaned scope (a failed
  // provision marks the row failed but doesn't release its shared-plane scope) — from
  // colliding on "scope slug 'x' already taken". The hostname below still prefers the clean
  // name, so the URL stays `meridian.global.substrat.run` whenever it's free.
  const slug = `${nameSlug}-${scopeTail}`;
  const tenantSlug = `t-${cp.tenantId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-10)}`;

  if (!input.resumeBinding) await step('directory', async () => {
    await cp.ensureTenant(tenantSlug, input.tenantName ?? 'Workspace');
    // The tenant must hold the vertical's SKU flags BEFORE the instance provisions:
    // the control plane gathers entitlements at provision time and delivers them with
    // it (#310), and the vertical's projected gate fails closed on an empty set (#443).
    // `installEntitlements` derives `[slug]` when nothing is declared, so a fresh
    // install is never born unentitled to its own vertical.
    for (const key of installEntitlements(input.verticalSlug, input.appEntitlements)) {
      await cp.grantEntitlement(key);
    }
    // #3625 (K-64): an install, refused while the tenant already has this app's home scope.
    await cp.provisionScope({ scopeId: input.appScopeId, slug, name: input.name, vertical: input.verticalSlug, jurisdiction: 'global', install: true });
  });

  // The install form's config rides WITH provisioning (#426): the instance is born
  // configured — an issuer with its admin, an app with its keys — instead of live-but-
  // unconfigured until a later Env-tab save. Empty values are omitted (an untouched
  // optional field is not a delivery).
  const config = Object.fromEntries(
    (input.appConfig ?? []).filter((e) => e.value !== '').map((e) => [e.key, e.value]),
  );
  // The vertical round-trip: tenant stores minted + bound and /internal/provision called
  // (control-plane side). A failure here carries the vertical's refusal VERBATIM (#428) —
  // recorded on this step, so the diagnosis survives the toast.
  const provision = async (ownerEmail?: string) => {
    const issuer = input.issuer;
    const send = (deliver: boolean) => cp.provisionInstance(input.verticalSlug, {
      scopeId: input.appScopeId,
      owner: input.owner,
      slug,
      name: input.name,
      ...(deliver && Object.keys(config).length > 0 ? { config } : {}),
      ...(ownerEmail ? { ownerEmail } : {}),
    });
    // A previous attempt can already be live. Ask before replaying any settings
    // so edits made directly in the issuer are kept even after a lost response.
    const probe = issuer && resume;
    let ack = await send(!probe);
    if (probe && ack?.result?.administratorReady === 'false') ack = await send(true);
    if (issuer && ack?.result?.administratorReady === undefined) {
      throw new UnsupportedIssuerVersion('This issuer version does not support administrator confirmation. Update the issuer and resume installation.');
    }
    if (issuer && ack?.result?.administratorReady !== 'true') {
      throw new Error('The issuer did not confirm administrator setup. Check the installed version and retry.');
    }
    return ack;
  };
  // #3723: the seat is reserved for the installer's verified address, so their first sign-in
  // claims it whenever it comes, with no window to miss. A vertical that cannot reserve refuses
  // with 501 before it writes a seat, or after recording a window; either way provisioning again
  // without the address converges (K-31) on today's first-sign-in window, rather than failing an
  // install the vertical would otherwise take.
  const instance = input.resumeBinding || input.alreadyProvisioned ? undefined : await step('provision', async () => {
    if (!input.ownerEmail) return provision();
    try {
      return await provision(input.ownerEmail);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 501) return provision();
      throw e;
    }
  });
  const provisionResult = instance?.result;

  await step('activate', async () => {
    // Pin the scope to the vertical's prod version so the router dispatches on it once
    // Workers-for-Platforms is enabled (D-35). No promoted version today ⇒ this is a
    // no-op and the router serves via the static `VERTICAL_<slug>` binding. It is the
    // ONLY thing that differs between the static bring-up and dynamic dispatch, so the
    // dashboard needs NO change when WfP flips on — only the deploy mechanism does.
    // A read that failed is no answer: taken for "no version", the install would come up without one. An app the
    // platform does not hold (404) has none.
    const channels = await cp.listChannels(input.verticalSlug, 'throw').catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 404) return [];
      throw e;
    });
    const prod = channels.find((ch) => ch.channel === 'prod');
    if (input.expectedProdVersionId && prod?.versionId !== input.expectedProdVersionId) {
      throw substratError('conflict', 'The prod version changed during installation. Rerun install to check its settings.');
    }
    // Bound before it comes up: an install that is up is bound only once its script is on record. One that could not be
    // bound stays `provisioning`, so sending the install again finishes it. One bound already finishes on that version,
    // whose script holds its data: moving it to what prod names by now is an update of its own.
    const bound = input.alreadyProvisioned ? await cp.boundVersionId(input.appScopeId, { strict: true }) : instance?.boundVersionId;
    if (prod && !bound) await cp.bindScopeVersion(input.appScopeId, prod.versionId);
    if (!input.resumeBinding) await cp.activateScope(input.appScopeId);
  });

  const domain = input.baseDomain ?? 'substrat.run';
  // Tenant-suffixed by preference (`callout-sesamy`), the scope-tailed slug as the
  // collision fallback; the unsuffixed ladder only for callers with no handle.
  const labels = input.teamHandle
    ? [`${nameSlug}-${input.teamHandle}`, `${slug}-${input.teamHandle}`]
    : [nameSlug, slug];
  // The vertical's DECLARED surfaces (K-26): the clean hostname fronts the primary
  // surface; every OTHER declared surface gets its own `<base>-<surface>` hostname —
  // the same mint the Domains tab uses — so a multi-surface app arrives with a URL per
  // surface, not just one. A vertical that declares none keeps the historic
  // single `app` binding, so nothing changes for the common case.
  const surfaces = await declaredSurfacesOn(cp, input.verticalSlug);
  const primary = primarySurface(surfaces);
  // An exhausted ladder records a FAILED hostname step (honest — the app has no URL)
  // but does not fail the install: the row still goes active URL-less, exactly as
  // before, and the hostname self-heal / Domains tab can repair it later.
  const bound = await step('hostname', async () => {
    for (const label of labels) {
      const hostname = `${label}.global.${domain}`;
      try {
        await cp.bindHostname({ hostname, scopeId: input.appScopeId, surface: primary, canonical: true });
      } catch {
        // Global-uniqueness collision or transient on the primary — try the next candidate.
        continue;
      }
      // The primary hostname is bound at the router now — the app is reachable, and this is
      // the value the dashboard must record. Everything below is best-effort: a failure in
      // activation or a secondary surface must NOT discard the hostname we just bound (that
      // stranded the dashboard's record — a null column — while the app ran fine).
      await cp.setHostnameStatus(hostname, 'active').catch(() => {});
      // Bind the remaining surfaces off the SAME base that won the collision ladder, so they
      // share the app's chosen label (`acme` → `acme-eka`).
      await bindDeclaredSurfaces({
        base: label,
        suffix: `global.${domain}`,
        surfaces,
        primary,
        alreadyBound: new Set(),
        bind: async (h, surface) => {
          await cp.bindHostname({ hostname: h, scopeId: input.appScopeId, surface, canonical: true });
          await cp.setHostnameStatus(h, 'active');
        },
      });
      return hostname;
    }
    throw new Error(`no hostname could be bound under global.${domain} (every name candidate was taken)`);
  }).catch(() => null);
  return { hostname: bound, ...(provisionResult ? { provisionResult } : {}), ...(instance?.ownerAddressReserved === true ? { ownerAddressReserved: true as const } : {}) };
}

/**
 * App-contracts §6: what an install of `verticalSlug` binds to, from the person's two choices, and why its
 * `contracts` step would refuse it. Judged on the install preflight's plan, from the version the install
 * would bind and the team's live installs, by the function the control plane's binding route applies, so the
 * refusal is the one the step would meet: a use no install fits, a plugin with no one host, a choice that is
 * needed or does not fit, an app's uses split across two installs of one app. The people master and the
 * contract choice are one choice where they come from one app (`oneInstallChoice`), and what comes back is
 * what both steps are handed. The dashboard can defer a failed lookup to the binding steps.
 * A CLI install requires these reads to succeed before it provisions anything.
 */
export async function installChoiceIn(
  cp: TenantPlane,
  tenantId: TenantId,
  verticalSlug: string,
  asked: { peopleMaster?: string | undefined; contracts?: ContractBindingChoice | undefined },
  mode: 'best-effort' | 'strict' = 'best-effort',
): Promise<{ peopleMaster?: string | undefined; contracts?: ContractBindingChoice | undefined; refused?: { code: string; message: string } | undefined }> {
  const unread = (error: unknown) => {
    if (mode === 'strict') throw error;
    return null;
  };
  const preflight = await cp.installPreflight(verticalSlug).catch(unread);
  if (!preflight?.contracts) return asked;
  const master = preflight.named.find((n) => n.via.includes('people'))?.app;
  const live = master === undefined ? null : await Promise.all([cp.getTenant(), cp.listActiveScopes()]).catch(unread);
  // The master's installs could not be read, so the two choices cannot be compared: as an unread plan.
  if (master !== undefined && !live) return asked;
  const people = live && {
    master: master!,
    installs: live[1]
      .filter((s) => isPeerInstanceOf(s, { id: tenantId, slug: live[0]?.slug ?? null }, master!))
      .map((s) => ({ scopeId: s.id, app: s.vertical! })),
    ...(asked.peopleMaster ? { chosen: asked.peopleMaster } : {}),
  };
  return { ...asked, ...oneInstallChoice(preflight.contracts, asked.contracts, people) };
}

/** One install a choice can name: its scope and the name the team's Apps list shows. */
export interface InstallCandidate {
  scopeId: string;
  name: string;
}

/**
 * What an install of `verticalSlug` leaves to the person to choose, before anything is made: the
 * install it takes its people from (K-63), and a plugin's host or the install each of an app's uses
 * binds to (app-contracts §5 guard 2), with `refusal` why the install is refused whatever is chosen.
 * Read from the install preflight (#3611), from the version an install would bind, against the team's
 * live installs, the set the binding steps choose from. A control plane without the preflight (404,
 * 501), or an app this team may not read, leaves nothing to choose.
 */
export interface InstallChoices {
  people: { master: string | null; candidates: InstallCandidate[] };
  /**
   * A use marked `optional` (D-89) owes no choice: with several candidates and none chosen, the install leaves it unbound.
   * `hostUses` are the other installs' optional uses this install would be bound for (D-89, owner decision 2026-12-17),
   * each named as the Apps list names it, with how the use calls: the form shows them, and the install binds them.
   */
  contracts: {
    plugin: boolean;
    hosts: InstallCandidate[];
    uses: Array<{ contract: string; optional?: true; candidates: InstallCandidate[] }>;
    refusal: string | null;
    hostUses: Array<InstallCandidate & { contract: string; as?: 'person'; personalData?: true }>;
  };
}

/**
 * `only` reads the one half a caller shows (the dashboard's two choice routes): the other comes back
 * empty, and the reads only it needs are not made. The workspace row is read for the people master
 * alone, so a contract choice never waits on it.
 */
export async function installChoicesOn(cp: TenantPlane, verticalSlug: string, only?: 'people' | 'contracts'): Promise<InstallChoices> {
  const none: InstallChoices = { people: { master: null, candidates: [] }, contracts: { plugin: false, hosts: [], uses: [], refusal: null, hostUses: [] } };
  const preflight = await cp.installPreflight(verticalSlug).catch((e: unknown) => {
    if (only && e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return null;
    throw e;
  });
  if (!preflight) return none;
  const master = only === 'contracts' ? null : (preflight.named.find((n) => n.via.includes('people'))?.app ?? null);
  const plan = only === 'people' ? undefined : preflight.contracts;
  const hostUses = only === 'people' ? [] : (preflight.hostUses ?? []);
  if (!master && !plan && hostUses.length === 0) return none;
  const [tenantRow, scopes] = await Promise.all([master ? cp.getTenant() : null, cp.listActiveScopes()]);
  const named = (scopeId: string): InstallCandidate => ({ scopeId, name: scopes.find((s) => s.id === scopeId)?.name ?? scopeId });
  const tenant = { id: cp.tenantId, slug: tenantRow?.slug ?? null };
  const shown = hostUses.map((u) => ({ ...named(u.scopeId), contract: u.contract, ...(u.as ? { as: u.as } : {}), ...(u.personalData ? { personalData: u.personalData } : {}) }));
  return {
    people: {
      master,
      candidates: master
        ? scopes.filter((s) => isBoundPeerTarget(s, scopes, tenant, master, false)).map((s) => ({ scopeId: s.id, name: s.name }))
        : [],
    },
    contracts: plan
      ? {
          plugin: plan.plugin,
          hosts: offeredHostsOf(plan).map(named),
          uses: plan.plugin
            ? []
            : plan.uses.map((u) => ({
                contract: u.contract,
                ...(u.optional ? { optional: true as const } : {}),
                candidates: u.candidates.filter((x) => x.misfits.length === 0).map((x) => named(x.scopeId)),
              })),
          refusal: plan.refusals.length > 0 ? plan.refusals.map(refusalText).join('; ') : null,
          hostUses: shown,
        }
      : { ...none.contracts, hostUses: shown },
  };
}

/** The outcome of an update: whether it moved, and the version labels either side. */
export interface UpdateAppResult {
  /** False when the app was already on the prod version (no rebind, no event). */
  updated: boolean;
  /** The version label the app runs after this call, e.g. "0.0.12" (null if unlabelled). */
  version: string | null;
  /** The version label it ran before, e.g. "0.0.9" (null if it had none/unknown). */
  previousVersion: string | null;
}

/** The move an update is about to make, handed to its caller before the bind (`beforeBind`). */
export interface PlaneUpdateMove {
  prodVersionId: string;
  boundVersionId: string | null;
  /** The labels either side, as `UpdateAppResult` carries them. */
  from: string | null;
  to: string | null;
}

/**
 * Move one install to its app's current prod version — the missing half of promotion: a promote moves
 * the app's channel, not the installs already pinned to the version they got. A no-op, and silent, when
 * the install is already current. `beforeBind` is the caller's own step between deciding and moving (the
 * dashboard asks what the move would break and records it); without one the bind route's own refusals
 * answer, an export break among them (#1756). The surfaces a newer version declares get their URLs
 * afterwards, best-effort (`reconcileSurfacesOnPlane`), unless the caller binds them itself.
 */
export async function updateOnPlane(
  cp: TenantPlane,
  input: {
    appScopeId: ScopeId;
    verticalSlug: string;
    /** Fork-before-promote (§4): snapshot pre-migration data before the rebind. */
    snapshot?: boolean | undefined;
    /** #1756: update even though prod drops an export another app in this tenant imports. */
    acknowledge?: BindAcknowledgement | undefined;
    beforeBind?: (move: PlaneUpdateMove) => Promise<void>;
  },
): Promise<UpdateAppResult> {
  // The channel first, then the binding: a promote landing between the two reads then shows as a move to
  // make rather than as "already current". The binding is read strictly, since an unread one is not "none".
  const prodVersionId = (await cp.listChannels(input.verticalSlug, 'throw')).find((ch) => ch.channel === 'prod')?.versionId;
  if (!prodVersionId) throw substratError('conflict', `'${input.verticalSlug}' has no version on its prod channel. Promote a version to prod before updating.`);
  const [boundVersionId, versions] = await Promise.all([
    cp.boundVersionId(input.appScopeId, { strict: true }),
    cp.listVersions(input.verticalSlug),
  ]);
  const label = (id: string | null | undefined): string | null => (id ? versions.find((v) => v.id === id)?.version ?? null : null);
  const to = label(prodVersionId);
  const from = label(boundVersionId);
  // Already current — nothing to rebind, and nothing worth an Activity entry.
  if (prodVersionId === boundVersionId) return { updated: false, version: to, previousVersion: from };
  await input.beforeBind?.({ prodVersionId, boundVersionId, from, to });
  await cp.bindScopeVersion(input.appScopeId, prodVersionId, { snapshot: input.snapshot, acknowledge: input.acknowledge });
  return { updated: true, version: to, previousVersion: from };
}

/**
 * The install's default hostname among its bindings: the earliest canonical active one, since
 * provisioning binds the primary surface first, else any active one, else the first. Null for none.
 */
export function defaultHostnameAmong(bindings: ReadonlyArray<Pick<HostnameBindingRow, 'hostname' | 'canonical' | 'status' | 'createdAt'>>): string | null {
  const sorted = [...bindings].sort((a, b) => ((a.createdAt ?? '') < (b.createdAt ?? '') ? -1 : 1));
  const best = sorted.find((b) => b.canonical && b.status === 'active') ?? sorted.find((b) => b.status === 'active') ?? sorted[0];
  return best?.hostname ?? null;
}

/** `defaultHostnameAmong` over the install's live bindings; null when they cannot be read. */
export async function defaultHostnameOn(cp: Pick<TenantPlane, 'listHostnames'>, scopeId: ScopeId): Promise<string | null> {
  return defaultHostnameAmong(await cp.listHostnames(scopeId).catch(() => []));
}

/**
 * Bind a URL for every DECLARED surface of an install that lacks one — the update-time half of the
 * install-time binding (`provisionOnPlane`). Surfaces evolve additively, so a newer version may declare
 * one the install did not have: its `<base>-<surface>` hostname is minted off the install's own platform
 * hostname (`<label>.global.<domain>`, the primary surface's where it has one), never a custom domain,
 * and an install with no platform hostname gets none. Idempotent and best-effort per surface.
 */
export async function reconcileSurfacesOnPlane(
  cp: TenantPlane,
  input: { appScopeId: ScopeId; verticalSlug: string; baseDomain?: string | undefined },
): Promise<void> {
  const surfaces = await declaredSurfacesOn(cp, input.verticalSlug);
  if (surfaces.length < 2) return; // nothing beyond the primary to bind
  const primary = primarySurface(surfaces);
  const suffix = `global.${input.baseDomain ?? 'substrat.run'}`;
  const existing = (await cp.listHostnames(input.appScopeId)).filter((h) => h.status === 'active');
  const platform = existing.filter((h) => !h.customHostnameId && parseHostname(h.hostname)?.rest === suffix);
  const base = platform.find((h) => h.surface === primary && h.canonical) ?? platform.find((h) => h.surface === primary);
  const parsed = base ? parseHostname(base.hostname) : undefined;
  if (!parsed) return;
  await bindDeclaredSurfaces({
    base: parsed.label,
    suffix,
    surfaces,
    primary,
    alreadyBound: new Set(existing.map((h) => h.surface)),
    bind: async (hostname, surface) => {
      await cp.bindHostname({ hostname, scopeId: input.appScopeId, surface, canonical: true });
      await cp.setHostnameStatus(hostname, 'active');
    },
  });
}
