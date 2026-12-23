import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';
import { admissionReview, promotionAcknowledgement } from './registry.js';

/**
 * Who may build in the studio for one scope (D-94): the platform contract an app OFFERS when the
 * people who sign in at it may build plugins for the scopes it holds.
 *
 * A person who signs in at an app's issuer, and never at the platform, opens the studio for one
 * scope. The platform asks the app's install that holds that scope whether this login may build
 * for it, through the operation the app's offer of {@link STUDIO_BUILDER_CONTRACT} names. The
 * platform is the caller, so no binding is involved. Only an app whose `model.json` offers the
 * contract can let anyone build this way.
 *
 * The answer is kept for at most {@link STUDIO_BUILDER_ANSWER_TTL_MS} and then asked again. When
 * it has expired and the app does not answer, nobody is let in. A person the app stops answering
 * for keeps an open studio session for at most that long.
 */
export const STUDIO_BUILDER_CONTRACT = '@substrat/studio.builder@1';

/**
 * The platform contracts the PLATFORM itself calls, as opposed to one an install calls through a
 * binding (`@substrat/identity.person@1` is called by a dependent app). A module's offer of one of
 * these seats the keys its operations check for the module's system principal at provision, as a
 * schedule's keys are, since the platform has no install to admit (D-94). Nothing else does.
 */
export const PLATFORM_CALLED_CONTRACTS: readonly string[] = [STUDIO_BUILDER_CONTRACT];

/** The contract's one operation member: whether a login may build for a scope. */
export const STUDIO_BUILDER_MEMBER = 'mayBuild';

/** How long the platform keeps an app's answer before asking again (D-94: at most 300 seconds). */
export const STUDIO_BUILDER_ANSWER_TTL_MS = 300_000;

/**
 * The login asking to build, and the scope. `issuer` and `sub` are the login, exactly as the
 * issuer the scope signs in at proved them. `verifiedEmail` is the address that issuer verified,
 * or null, for an app that records people by address. `scopeId` is the scope the studio session
 * would act in, which the app holds.
 */
export const studioBuilderInput = z.object({
  issuer: z.string().min(1),
  sub: z.string().min(1),
  verifiedEmail: z.string().min(1).nullable(),
  scopeId,
});
export type StudioBuilderInput = z.infer<typeof studioBuilderInput>;

/**
 * The login alone: whom the app is asked about, again just before a build of theirs is published
 * (#4443). It is a person's data, so it is kept with an accepted build only until that build ends, and
 * travels in a request's body or the push credential: a header's value can reach a log.
 */
export const studioBuilderLogin = studioBuilderInput.omit({ scopeId: true });
export type StudioBuilderLogin = z.infer<typeof studioBuilderLogin>;

/** The part of a handed-over release's form naming the login an accepted build was pushed by, as JSON. */
export const BUILDER_LOGIN_FIELD = 'builderLogin';

/** Whether that login may build for that scope. Anything but `true` lets nobody in. */
export const studioBuilderOutput = z.object({ allowed: z.boolean() });
export type StudioBuilderOutput = z.infer<typeof studioBuilderOutput>;

/**
 * The contract's definition as an app writes its use or checks its offer against it
 * (`appContractsOf`): one operation member, {@link STUDIO_BUILDER_MEMBER}.
 */
export const studioBuilderContract = {
  operations: { [STUDIO_BUILDER_MEMBER]: { input: studioBuilderInput, output: studioBuilderOutput } },
} as const;

/**
 * One admission (D-94): the platform let a login build in the studio for a scope, because the app
 * holding it answered `allowed`. Written to the admin log of the tenant holding the scope
 * (`admitStudioBuilder`), naming the login, the app and the version that answered. The login's
 * address is not written: the issuer and subject name the login, and the address is the issuer's.
 */
export const studioBuilderAdmission = z.object({
  tenantId,
  scopeId,
  vertical: z.string().min(1),
  versionId: z.string().min(1),
  issuer: z.string().min(1),
  sub: z.string().min(1),
});
export type StudioBuilderAdmission = z.infer<typeof studioBuilderAdmission>;

/**
 * What a person confirmed when they installed a plugin in the studio (D-94), as the control plane's
 * answer gave it: the digest of the version's install review, and the binding of the promote review
 * over the version it replaces (`promote.base`, null for the first one). A version that went live
 * since changes the second, so the person is asked again. `entitlements` are the keys the app needs
 * that the tenant does not hold, which neither digest covers: they are the app's, not the version's.
 * Whoever runs the tenant adds them first: an install that names any is refused. The plugin's own
 * name is not among them while no other app goes by it: the install adds that key.
 */
export const studioInstallReview = admissionReview
  .extend({ promote: promotionAcknowledgement.shape.review.unwrap(), entitlements: z.array(z.string().min(1)).max(200) })
  .strict();
export type StudioInstallReview = z.infer<typeof studioInstallReview>;

/**
 * What the studio asks to install a plugin a login built for a scope (D-94): the login and the scope
 * as {@link studioBuilderInput} has them, and one version of the plugin. `review` is what the person
 * confirmed. Absent, the review is answered and nothing is made.
 */
export const studioInstallRequest = studioBuilderInput.extend({
  vertical: z.string().min(1),
  versionId: z.string().min(1),
  review: studioInstallReview.optional(),
});
export type StudioInstallRequest = z.infer<typeof studioInstallRequest>;

/**
 * One install a login confirmed in the studio (D-94), written to the admin log of the tenant holding
 * the scope (`confirmStudioInstall`) before it is made. `scopeId` is the scope the plugin was built
 * for, `installScopeId` the plugin's own. As {@link studioBuilderAdmission}, the login's address is
 * not written.
 */
export const studioInstallConfirmation = studioBuilderAdmission.extend({
  installScopeId: scopeId,
  reviewDigest: admissionReview.shape.digest,
});
export type StudioInstallConfirmation = z.infer<typeof studioInstallConfirmation>;
