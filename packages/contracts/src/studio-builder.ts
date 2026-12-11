import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';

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
