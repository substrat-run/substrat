import {
  appContractsOfManifestJson,
  bareSlug,
  declarableEntitlementKey,
  grantableEntitlements,
  ownNameEntitlement,
  placeRegistration,
  principalId,
  problemDetail,
  scopeId as scopeIdSchema,
  studioBuilderInput,
  studioInstallRequest,
  type PrincipalId,
  type Scope,
  type ScopeId,
  type StudioInstallRequest,
  type StudioInstallReview,
  type TenantId,
  type Vertical,
} from '@substrat-run/contracts';
import { promoteReviewDigest, ulid, type HostAdmin, type ReviewedVersion } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { contractBindingPlan, type ContractBindingAnswer } from './contract-binding.js';
import { BINDABLE_INSTALL_STATUSES, contractInstallsOf, offeringInstallsIn } from './install-preflight.js';
import { installReviewOf, type InstallReview } from './install-review.js';
import { bindManagedTenantHostname, registerManagedSignIn, type InstallSignInDeps } from './platform-drain.js';
import { reviewedVersionOf } from './reviewed-version.js';
import { studioBuilderAnswerFor, type StudioBuilderDeps } from './studio-builder.js';
import { followBinding } from './sign-in-record.js';
import { scopeIssuerOf, type ScopeIssuer, type StudioSignInDeps } from './studio-sign-in.js';

/**
 * The store owner's install of a plugin they built in the studio (D-94): who confirms it, what the
 * confirmation is bound to, and what it makes.
 *
 * D-94 has the person the app answers for a scope act for the tenant holding it in admitting and
 * confirming a plugin built for that scope, and for that scope alone. So every call asks the app
 * again, whatever the studio kept, and an app that does not answer stops it.
 *
 * ## Read, then confirm
 *
 * Without `review` the answer is the version's install review (#3613), beside that of the version it
 * would replace, and nothing is made. With it, the install goes ahead only while the stored rows
 * still give both digests it names: the install review's, and the promote review's over the version
 * live now (#2333), which is what the promote's acknowledgements are bound to. Anything else answers the review as it reads now, so nothing is installed on a confirmation of
 * something else.
 *
 * ## What the tenant does not hold
 *
 * A confirmation adds one entitlement at most: the plugin's own name (owner decision, 2026-12-11),
 * which switches on nothing but the plugin. Its maker chose that name, so it passes only while no
 * engine, no app the tenant can install and no app running in the tenant goes by it. The review names
 * every other key the plugin needs that the tenant does not hold, and the install is refused until the
 * workspace's owner allows them in the dashboard, or installs the plugin there. They come from the
 * app's registry row, which a push rewrites, so they are read again on every call.
 *
 * ## What it makes, and through what
 *
 * Nothing here provisions, promotes or binds by itself. Each step is a request to the control
 * plane's own route for it, made as the tenant that holds the scope (`asTenant`), the credential
 * that tenant's dashboard installs with. Every refusal those routes have for a tenant, a paused
 * payment, a second install, a blocked app, a contract that does not fit, holds here too.
 *
 * Judged before any of it: the app is that tenant's and was built for that scope, the version is
 * one of its versions, and the plugin's uses fit what the scope's app offers today.
 *
 * ## Where the person opens it
 *
 * Nobody but the tenant's dashboard gives an install an address and a sign-in, and a store owner has
 * no dashboard. So the platform does both, through the two steps it finishes a provisioned tenant with
 * (`platform-drain.ts`): a default hostname under the tenant's name, and a sign-in client at the
 * auth-server the store signs in at, with the plugin listed there as one of the person's places
 * beside the tenant's others. The person then signs in to the plugin as they signed in to the studio,
 * and takes the seat reserved for their address. A plugin that has a sign-in keeps it, whoever gave
 * it, so a newer version never undoes a choice the tenant made in its dashboard. A plugin whose
 * deployment takes no sign-in, or a platform that binds no hostnames, is installed without one, and
 * the answer says so.
 *
 * ## Again
 *
 * Every step converges, so a confirmation that stopped half way is confirmed again: the tenant's
 * live install of the plugin is the one finished, and its owner principal is derived from its scope,
 * not minted. A newer version of an installed plugin is confirmed the same way, and is promoted.
 *
 * The tenant's own rights stand over all of it (D-80): the plugin is an ordinary install of the
 * tenant, which its own credential lists, suspends and archives. A confirmation brings back neither
 * one the tenant suspended nor one it archived: after an archive the tenant makes a new install,
 * and the person's next version goes to that.
 */

export interface StudioInstallDeps extends Pick<InstallSignInDeps, 'hostnameDomain'> {
  admin: HostAdmin;
  actor: StudioBuilderDeps['actor'];
  /** The deployment serving a scope: the auth-server's, and the plugin's own. */
  resolveVerticalForScope: StudioSignInDeps['resolveVerticalForScope'];
  ask: StudioBuilderDeps['ask'];
  /** Make one request to this control plane's own API as `tenantId`, with that tenant's credential. */
  asTenant: (tenantId: TenantId, path: string, init: { method: string; body?: string }) => Promise<Response>;
}

export type StudioInstallAnswer =
  /** Nothing was made: what the person is asked to confirm. `confirm.entitlements` is what the tenant lacks, which refuses the confirmation. */
  | { outcome: 'review'; review: InstallReview; replaces: InstallReview | null; confirm: StudioInstallReview }
  /** `hostname` is where the plugin answers, null for none; `signsIn` whether a person signs in there as they did in the studio. */
  | { outcome: 'installed'; scopeId: ScopeId; versionId: string; seated: 'reconciled' | 'pending'; hostname: string | null; signsIn: boolean };

export async function studioInstallFor(deps: StudioInstallDeps, tenantId: TenantId, unparsed: StudioInstallRequest): Promise<StudioInstallAnswer> {
  const request = studioInstallRequest.parse(unparsed);
  const { admin, actor } = deps;
  const login = studioBuilderInput.parse(request);
  const answer = await studioBuilderAnswerFor({ admin, actor, ask: deps.ask }, tenantId, login);
  if (!answer.allowed) throw new ControlPlaneError(403, `the app holding scope ${request.scopeId} does not let this person build for it`);

  const verticals = await admin.listVerticals(actor);
  const app = verticals.find((v) => v.slug === request.vertical);
  // One answer for an unknown app, another tenant's and one built for another scope, or for none.
  if (!app || app.ownerTenant !== tenantId || app.builtForScope !== request.scopeId) {
    throw new ControlPlaneError(404, `no app '${request.vertical}' built for scope ${request.scopeId}`);
  }
  const review = await installReviewOf({ admin, actor }, app.slug, { withholdSql: false, versionId: request.versionId });
  if (!review) throw new ControlPlaneError(404, `no version ${request.versionId} of '${app.slug}'`);
  const existing = await installOf(deps, tenantId, app.slug);
  if (existing && existing.status !== 'active' && existing.status !== 'provisioning') {
    throw new ControlPlaneError(409, existing.status === 'suspended'
      ? `'${app.slug}' is suspended in this workspace: the workspace's owner turns it on again`
      : `'${app.slug}' was removed from this workspace: the workspace's owner installs it again`);
  }
  const held = new Set((await admin.listEntitlements(actor, tenantId)).map((e) => e.entitlementKey));
  const lacked = installKeysOf(app, verticals).filter((key) => !held.has(key)).sort();
  const name = ownNameEntitlement(app.slug, [
    ...verticals.filter((v) => v.ownerTenant === tenantId || v.listed).map((v) => v.slug),
    ...(await admin.listScopes(actor, { tenantId })).flatMap((s) => (s.vertical && s.status !== 'archived' && s.status !== 'reaped' ? [s.vertical] : [])),
  ]);
  const entitlements = lacked.filter((key) => key !== name);
  const prod = (await admin.listChannels(actor, app.slug)).find((ch) => ch.channel === 'prod')?.versionId ?? null;
  const confirm: StudioInstallReview = {
    digest: review.review.digest,
    promote: { base: prod, digest: await promoteReviewDigest(prod ? await reviewedVersion(deps, app.slug, prod) : null, await reviewedVersion(deps, app.slug, request.versionId)) },
    entitlements,
  };
  if (!request.review || !sameConfirmation(request.review, confirm)) {
    const replaces = prod && prod !== request.versionId ? await installReviewOf({ admin, actor }, app.slug, { withholdSql: false, versionId: prod }) : null;
    return { outcome: 'review', review, replaces, confirm };
  }

  if (entitlements.length > 0) {
    throw new ControlPlaneError(409, `'${app.slug}' needs ${entitlements.join(', ')}, which this workspace does not have: the workspace's owner allows it in the dashboard, under Apps`);
  }
  const declared = appContractsOfManifestJson(await admin.versionManifest(actor, app.slug, request.versionId));
  const offering = offeringInstallsIn(await contractInstallsOf({ admin, actor }, tenantId, BINDABLE_INSTALL_STATUSES));
  const plan = declared ? contractBindingPlan(declared, offering, request.scopeId) : null;
  if (!plan?.hosts.includes(request.scopeId)) {
    throw new ControlPlaneError(409, `version ${review.version.version} of '${app.slug}' uses a contract the app holding scope ${request.scopeId} does not offer now`);
  }
  // D-84's owner seat: with no verified address there is nobody to reserve it for, and the first
  // person to sign in to the plugin would take it.
  if (!login.verifiedEmail) throw new ControlPlaneError(409, 'the sign-in carries no address its issuer verified, so the plugin could not be given an owner');

  const scopeId = existing?.id ?? scopeIdSchema.parse(ulid());
  // Found before anything is made: an auth-server that cannot be reached stops the install here.
  const issuer = await scopeIssuerOf(deps, tenantId, request.scopeId);

  // D-94: each install made this way is written to the admin log of the tenant holding the scope,
  // before it is made. A host that cannot write it installs nothing.
  if (!admin.confirmStudioInstall) throw new ControlPlaneError(501, 'this host cannot record an install confirmed in the studio (D-94)');
  await admin.confirmStudioInstall(actor, {
    tenantId,
    scopeId: request.scopeId,
    vertical: app.slug,
    versionId: request.versionId,
    installScopeId: scopeId,
    reviewDigest: review.review.digest,
    issuer: login.issuer,
    sub: login.sub,
  });

  const call = async <T>(path: string, method: string, body?: unknown): Promise<T> => {
    const res = await deps.asTenant(tenantId, path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const parsed: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new ControlPlaneError(res.status, problemDetail(parsed) ?? `${method} ${path} answered ${res.status}`);
    return parsed as T;
  };
  // Before the instance is provisioned: what it is born holding is read then.
  if (name && lacked.includes(name)) await call(`/tenants/${tenantId}/entitlements/${name}`, 'PUT');
  const slugPath = `/verticals/${encodeURIComponent(app.slug)}`;
  const scopePath = `/tenants/${tenantId}/scopes/${scopeId}`;

  const serving = (await admin.verticalServing(actor, app.slug))?.versionId;
  if (prod !== request.versionId || (serving !== undefined && serving !== request.versionId)) {
    // What the person confirmed shows both sides, the permission surface and every migration, and is
    // bound to them: the promote refuses if the live version moved since.
    await call(`${slugPath}/channels/prod/promote`, 'POST', {
      versionId: request.versionId,
      acknowledge: { permissionChange: true, migrationChange: true, review: confirm.promote },
    });
  }
  if (existing?.status !== 'active') {
    const slug = `${bareSlug(app.slug)}-${scopeId.slice(-6).toLowerCase()}`;
    if (!existing) {
      await call('/scopes', 'POST', { tenantId, scopeId, slug, name: app.name, vertical: app.slug, jurisdiction: 'global', install: true });
    }
    await call(`${slugPath}/instances`, 'POST', {
      tenantId,
      scopeId,
      owner: await studioOwnerOf(scopeId),
      slug,
      name: app.name,
      ownerEmail: login.verifiedEmail,
    });
    await call(`${scopePath}/activate`, 'POST');
  }
  // A promote moves the tenant's installs with it where the version is served in place; one it did
  // not move, a new one included, is bound here.
  if ((await admin.getScopeRecord(actor, tenantId, scopeId))?.verticalVersionId !== request.versionId) {
    await call(`${scopePath}/version`, 'POST', { versionId: request.versionId });
  }
  const bound = await call<ContractBindingAnswer>(`${scopePath}/contract-bindings`, 'POST', { host: request.scopeId });
  const seats = bound.bindings.map((b) => b.seated).filter((s) => s !== undefined);
  const { hostname, signsIn } = await openAt(deps, tenantId, scopeId, app, issuer);
  return {
    hostname,
    signsIn,
    outcome: 'installed',
    scopeId,
    versionId: request.versionId,
    seated: seats.some((s) => s.outcome === 'pending') ? 'pending' : 'reconciled',
  };
}

/** Whether what the person confirmed is what the rows give now. */
function sameConfirmation(confirmed: StudioInstallReview, now: StudioInstallReview): boolean {
  return (
    confirmed.digest === now.digest &&
    confirmed.promote.base === now.promote.base &&
    confirmed.promote.digest === now.promote.digest &&
    confirmed.entitlements.length === now.entitlements.length &&
    now.entitlements.every((key) => confirmed.entitlements.includes(key))
  );
}

/** Give the plugin's install an address, and a sign-in there at the store's auth-server unless it has one. */
async function openAt(
  deps: StudioInstallDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  app: Vertical,
  issuer: ScopeIssuer,
): Promise<{ hostname: string | null; signsIn: boolean }> {
  const { admin, actor } = deps;
  const at: InstallSignInDeps = { host: { admin }, actor, hostnameDomain: deps.hostnameDomain };
  const [tenant, scope] = await Promise.all([admin.getTenant(actor, tenantId), admin.getScopeRecord(actor, tenantId, scopeId)]);
  const vertical = scope && (await deps.resolveVerticalForScope(scope));
  if (!tenant || !scope || !vertical) throw new ControlPlaneError(503, `no deployment is bound for '${app.slug}'`);
  const hostname = await bindManagedTenantHostname(at, { tenantId, scopeId, tenantSlug: tenant.slug, vertical: app.slug });
  if (!hostname) return { hostname, signsIn: false };
  if (await admin.scopeSignIn?.(actor, tenantId, scopeId)) return { hostname, signsIn: true };
  // The name a person's account page lists it under: the app's, unless that is not one line of text.
  const name = placeRegistration.shape.name.safeParse(app.name);
  const registered = await registerManagedSignIn(at, issuer, {
    tenantId,
    scopeId,
    hostname,
    name: name.success ? name.data : bareSlug(app.slug),
    verticalAt: followBinding(deps, scope, vertical, deps.resolveVerticalForScope),
    beside: true,
  });
  return { hostname, signsIn: registered !== 'unconfigurable' };
}

/** One version as a promote review reads it. */
async function reviewedVersion({ admin, actor }: StudioInstallDeps, app: string, versionId: string): Promise<ReviewedVersion> {
  const version = await admin.getVersion(actor, versionId, app);
  if (!version) throw new ControlPlaneError(404, `no version ${versionId} of '${app}'`);
  return reviewedVersionOf(admin, actor, app, version);
}

/** The entitlement keys an install of `app` holds: what it may declare, else its own name, as the dashboard's install asks. */
function installKeysOf(app: Vertical, all: readonly Vertical[]): string[] {
  const slugs = app.tenantProvisioner ? all.map((v) => bareSlug(v.slug)) : undefined;
  const declared = grantableEntitlements(app.slug, app.entitlements ?? [], slugs);
  if (declared.length > 0) return declared;
  return declarableEntitlementKey(app.slug, bareSlug(app.slug), slugs) ? [bareSlug(app.slug)] : [];
}

/** The tenant's primary install of `app`: the live one, else the last one it removed, else undefined. */
async function installOf(deps: StudioInstallDeps, tenantId: TenantId, app: string): Promise<Scope | undefined> {
  const scopes = await deps.admin.listScopes(deps.actor, { tenantId, vertical: app });
  const installs = scopes.filter((s) => !s.forkedFrom && s.kind !== 'preview');
  return installs.find((s) => s.status !== 'archived' && s.status !== 'reaped') ?? installs.at(-1);
}

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The owner principal of the plugin's install: the same for the same scope, so a repeated provision seats no second owner. */
export async function studioOwnerOf(scopeId: ScopeId): Promise<PrincipalId> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`studio-install-owner:${scopeId}`)));
  let out = ULID_ALPHABET[digest[0]! & 7]!;
  for (let i = 1; i < 26; i++) out += ULID_ALPHABET[digest[i]! & 31]!;
  return principalId.parse(out);
}
