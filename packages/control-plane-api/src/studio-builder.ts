import {
  PLATFORM_CALLED_CONTRACTS,
  STUDIO_BUILDER_CONTRACT,
  STUDIO_BUILDER_MEMBER,
  appContractsOfManifestJson,
  studioBuilderInput,
  studioBuilderOutput,
  type PlatformActorId,
  type Scope,
  type EmittedAppContracts,
  type StudioBuilderInput,
  type TenantId,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { runningVersionOf } from './platform-scope-stores.js';
import { recordedIssuerOf } from './studio-sign-in.js';
import type { ScopeBuilderGrant } from './scope-builder-token.js';

/**
 * The app's answer to whether a login may build in the studio for one scope (D-94).
 *
 * The platform asks the install that holds the scope, through the operation its running version's
 * offer of `@substrat/studio.builder@1` names. The platform is the caller, so no binding is read.
 * Only what the platform recorded decides who is asked and about which login:
 *
 * - The scope must be an active scope of an active tenant, served by an app.
 * - The login's issuer must be the one the platform recorded for the scope's sign-in, or for its
 *   nearest ancestor with one (K-67): the issuer the studio signed the person in at.
 * - The app's running version must offer the contract. One that does not lets nobody in: the answer
 *   is `allowed: false` with the reason, never an error, so the studio can say why.
 *
 * Anything the app answers that does not parse is an error (502), not a `false`: the caller keeps
 * nobody in on an error either, but the two read differently in its log. The answer is not kept
 * here. The studio keeps it at most `STUDIO_BUILDER_ANSWER_TTL_MS`.
 */

export interface StudioBuilderDeps {
  admin: Pick<ScopeHost['admin'], 'getTenant' | 'getScopeRecord' | 'scopeSignIn' | 'verticalServing' | 'versionManifest' | 'admitStudioBuilder'>;
  actor: PlatformActorId;
  /** Run `operation` in the scope as the platform's studio, with `input`, and return what it answered. */
  ask: (scope: Scope, operation: string, input: StudioBuilderInput) => Promise<unknown>;
  /**
   * Mint the credential the studio pushes with for this login and scope (`scope-builder-token.ts`),
   * valid as long as the answer. Absent: an admitted login gets no credential, so it pushes nothing.
   */
  mintPushToken?: (grant: ScopeBuilderGrant) => Promise<string>;
}

/** Why the app's answer lets nobody in, when the platform decided it without asking. */
export type StudioBuilderRefusal = 'not_offered';

/**
 * What the studio builds for, told with an allowed answer: the tenant holding the scope, the app
 * serving it, and the contracts that app's running version offers, which are all a plugin built here
 * may use (`scope-build.ts` judges the push by the same). An offer only the platform calls is left out.
 */
export interface StudioPlace {
  tenant: { slug: string; name: string };
  app: string;
  offers: NonNullable<EmittedAppContracts['offers']>;
}

/** `pushToken`: the studio's credential for this login's pushes to this scope, never shown to the person. */
export type StudioBuilderAnswer = { allowed: true; place: StudioPlace; pushToken?: string } | { allowed: false; reason?: StudioBuilderRefusal };

export async function studioBuilderAnswerFor(
  deps: StudioBuilderDeps,
  tenantId: TenantId,
  unparsed: StudioBuilderInput,
): Promise<StudioBuilderAnswer> {
  const input = studioBuilderInput.parse(unparsed);
  const { admin, actor } = deps;
  const tenant = await admin.getTenant(actor, tenantId);
  if (!tenant || tenant.status !== 'active') throw new ControlPlaneError(404, `no active tenant ${tenantId}`);
  const scope = await admin.getScopeRecord(actor, tenantId, input.scopeId);
  if (!scope || scope.status !== 'active' || !scope.vertical) {
    throw new ControlPlaneError(404, `no active scope ${input.scopeId} served by an app in tenant ${tenantId}`);
  }
  const recorded = await recordedIssuerOf(admin, actor, scope);
  if (!recorded || recorded !== input.issuer) {
    throw new ControlPlaneError(404, `scope ${input.scopeId} does not sign in at ${input.issuer}`);
  }
  const { versionId } = await runningVersionOf(admin, actor, scope);
  if (!versionId) throw new ControlPlaneError(503, `the version scope ${input.scopeId} runs could not be named`);
  const offers = appContractsOfManifestJson(await admin.versionManifest(actor, scope.vertical, versionId))?.offers ?? {};
  const offer = offers[STUDIO_BUILDER_CONTRACT]?.operations?.[STUDIO_BUILDER_MEMBER];
  if (!offer) return { allowed: false, reason: 'not_offered' };
  const answered = studioBuilderOutput.safeParse(await deps.ask(scope, offer.operation, input));
  if (!answered.success) {
    throw new ControlPlaneError(502, `the app serving scope ${input.scopeId} answered ${STUDIO_BUILDER_CONTRACT} with something else`);
  }
  if (!answered.data.allowed) return { allowed: false };
  // D-94: every admission is written to the admin log of the tenant holding the scope, before it is
  // answered. A host that cannot write it admits nobody.
  if (!admin.admitStudioBuilder) throw new ControlPlaneError(501, 'this host cannot record a studio admission (D-94)');
  await admin.admitStudioBuilder(actor, {
    tenantId,
    scopeId: scope.id,
    vertical: scope.vertical,
    versionId,
    issuer: input.issuer,
    sub: input.sub,
  });
  const place: StudioPlace = {
    tenant: { slug: tenant.slug, name: tenant.name },
    app: scope.vertical,
    offers: Object.fromEntries(Object.entries(offers).filter(([contract]) => !PLATFORM_CALLED_CONTRACTS.includes(contract))),
  };
  if (!deps.mintPushToken) return { allowed: true, place };
  const pushToken = await deps.mintPushToken({ tenantId, tenantSlug: tenant.slug, scopeId: scope.id, issuer: input.issuer, sub: input.sub });
  return { allowed: true, place, pushToken };
}
