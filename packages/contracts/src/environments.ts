import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';
import { promotionAcknowledgement } from './registry.js';

/**
 * An app's environments (D-83, #3530 step 3). Every app has a production environment, and it is
 * what runs today: its installs, its serving script, the channel `prod`. A named environment beside
 * it is a name in the directory over a tagged, pinned preview of the app (`substrat preview create
 * --tag <name> --ttl none`): the preview's scope, the version bound to it and its hostname are the
 * environment's. A call or a link that names no environment means production.
 *
 * A named environment may serve from a script of its own (#3530 step 4): a version is uploaded onto
 * it in place, and the preview's data stays there from one version to the next instead of being
 * copied onto each version's script.
 *
 * A named environment causes no outside effects unless a person gives it connections of its own
 * (#3530 step 6, `effects: 'own-connections'`): then it may make, bind and use connections owned by
 * its own scope, and never the tenant's, which are production's. With `recorded-connections` (D-93 Q4)
 * the same holds and every call is answered from a recording the environment was given, never sent.
 * Without either choice it is inert, as every preview is, whatever it serves from.
 *
 * A serve into a named environment is judged by the two checkpoints against what THAT environment
 * serves (#3638, D-83's third position): a permission or migration change is refused until it is
 * acknowledged in that environment, and the acknowledgement is recorded with that environment's
 * serve. One given in another environment, or production's on a promote, never counts for it.
 *
 * An edge between two apps is bound per environment (D-83, #3530 step 5): a named environment's peer
 * call reaches the same environment of the app it calls, or the environment of it a person paired it
 * with (`setEnvironmentPeerPair`), which may have another name and is never production. One whose
 * target app has no such environment is answered from a recording the environment was given
 * (`peer-recording.ts`), or refused.
 *
 * A named environment has settings of its own (D-83, #3530): a value a person gives it for a setting
 * the app declares, held on its row and delivered to its scope on every serve, never production's.
 */

/** The production environment's identifier. It is never stored: production is what runs. */
export const PRODUCTION_ENVIRONMENT = 'prod' as const;

/**
 * A named environment's identifier: the same short DNS-safe label a preview's tag is, since the
 * environment is that preview, and never `prod`.
 */
export const environmentName = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'an environment name is a short DNS-safe label, e.g. staging')
  .refine((n) => n !== PRODUCTION_ENVIRONMENT, `'${PRODUCTION_ENVIRONMENT}' is the production environment, which every app has: name another`);

/**
 * What a named environment's own serving script runs (#3530 step 4): the script, the version last
 * uploaded onto it, and the Durable Object classes and migration tag its next in-place upload diffs
 * from. The script is fixed for the environment's life, because its scope's data lives there.
 */
export const environmentServing = z.object({
  ref: z.string().min(1),
  versionId: z.string().min(1),
  doClasses: z.array(z.string()),
  migrationTag: z.string().min(1),
});
export type EnvironmentServing = z.infer<typeof environmentServing>;

/**
 * A script a named environment of a LISTED app was served from before a newer major (D-83 with K-65,
 * owner decision 2026-12-06). A listed app's environment serves a newer semver major from a fresh
 * script of its own, as production does, and its scope moves there once; the script it left is kept,
 * holding the scope's rollback point (a snapshot) until that expires, and is then deleted. A private
 * app's environment serves every version in place on its one script and never has one.
 */
export const environmentEarlierMajor = z.object({
  major: z.number().int().nonnegative(),
  ref: z.string().min(1),
  /** The version that script last ran. */
  versionId: z.string().min(1),
  /** When the newer major's serve left it. */
  supersededAt: z.string().min(1),
});
export type EnvironmentEarlierMajor = z.infer<typeof environmentEarlierMajor>;

/**
 * What a serve's record write changes beside the serving record itself (D-83 with K-65):
 * `supersede` moves the environment onto a fresh script for a newer major and keeps the script it
 * leaves as an earlier major; `forget` drops earlier majors whose scripts were deleted.
 */
export interface EnvironmentServeChange {
  supersede?: { earlierMajor: number; at: string };
  forget?: readonly string[];
}

/**
 * What a named environment may cause outside the platform (D-83, #3530 step 6), a choice a person
 * makes per environment:
 *
 * - `none`: nothing, as every preview. What a row from before this choice existed reads as.
 * - `own-connections`: its outside effects go through connections owned by its own scope, and only
 *   those. It never reaches the tenant's connections, which are production's, and it is still never
 *   an end of an edge, never sends mail through the platform and runs no schedule.
 * - `recorded-connections`: as `own-connections`, with every call to a provider answered from the
 *   connector recording the environment holds for it and none sent (D-93 Q4). A call its recording has
 *   no answer for is refused, and so is every call to a provider it holds no recording for.
 */
export const environmentEffects = z.enum(['none', 'own-connections', 'recorded-connections']);
export type EnvironmentEffects = z.infer<typeof environmentEffects>;

/**
 * Which connections a scope's outside effects may go through (#3530 step 6), decided by the
 * directory from the scope's record and its environment's choice:
 *
 * - `all`: an install (a primary scope): the tenant's connections and the scope's own, as today.
 * - `own`: the scope of a named environment given connections of its own: the scope's own alone.
 * - `none`: every other scope that is not an install (a fork, a snapshot, any other preview).
 */
export const connectionReach = z.enum(['all', 'own', 'none']);
export type ConnectionReach = z.infer<typeof connectionReach>;

/**
 * One environment of one app in one tenant, as `HostAdmin.listEnvironments` answers it.
 *
 * - Production: `production: true`, `name: 'prod'`, its scopes the tenant's installs of the app
 *   (every primary scope that is not archived or reaped), and no `createdAt`: nobody created it.
 * - A named one: its scopes are the preview tagged with its name, while that preview exists. Empty
 *   only between a `--refresh`'s reap of the old preview and the new one's row.
 */
export const appEnvironment = z.object({
  tenantId,
  /** The app (in code, the vertical) the environment belongs to. */
  vertical: z.string().min(1),
  name: z.string().min(1),
  production: z.boolean(),
  scopeIds: z.array(scopeId),
  createdAt: z.string().nullable(),
  createdBy: z.string().nullable(),
  /**
   * #3530 step 4: a named environment's own serving script, or null while it serves from its
   * preview's version script. Absent on production, whose serving script is the app's.
   */
  serving: environmentServing.nullable().optional(),
  /** #3530 step 6: a named environment's choice of outside effects. Absent on production, which has every effect. */
  effects: environmentEffects.optional(),
  /** D-83 with K-65: the scripts a listed app's named environment left for a newer major, oldest first. Absent on production. */
  earlierMajors: z.array(environmentEarlierMajor).optional(),
  /**
   * D-83 (#3530): the apps a named environment's calls are answered from a recording for, while that app
   * has no environment of its name (`setEnvironmentPeerRecording`), by name. Absent on production, which
   * is never answered from one.
   */
  peerRecordings: z.array(z.string()).optional(),
  /**
   * D-93 Q3: the connectors a named environment holds a recording for (`setEnvironmentConnectorRecording`),
   * by provider. Absent on production, which is never answered from one.
   */
  connectorRecordings: z.array(z.string()).optional(),
  /**
   * D-83 (#3530): the environment of each target app a named environment's calls reach in place of the
   * one of its own name (`setEnvironmentPeerPair`), by target app. Absent on production, which is
   * paired with production alone, and on an environment paired by name only.
   */
  peerPairs: z.record(z.string(), z.string()).optional(),
  /**
   * D-83 (#3530): the settings a person gave a named environment of its own (`setEnvironmentSetting`),
   * by declared key. Delivered to its scope at once and again on every serve, after anything the app
   * carries from production (`previewCarry`), so its own value wins. Never a secret, which `secrets`
   * names, or a model choice. Absent on production, whose settings are each install's, and on an
   * environment given none.
   */
  settings: z.record(z.string(), z.string()).optional(),
  /**
   * D-83 (#3530): the declared keys of the secret settings a person gave a named environment of its own.
   * Names only: the values are held sealed and no read answers one. Delivered as `settings` are. Absent on
   * production and on an environment given none.
   */
  secrets: z.array(z.string()).optional(),
});
export type AppEnvironment = z.infer<typeof appEnvironment>;

/** The most settings one named environment holds of its own, plain and secret counted together. */
export const ENVIRONMENT_SETTINGS_MAX = 64;

/** The longest value an environment's own setting may hold, in characters. */
export const ENVIRONMENT_SETTING_VALUE_MAX = 4096;

/**
 * `PUT /verticals/:slug/environments/:name/settings/:key`: the named environment's own value for a
 * setting the app declares (D-83, #3530), never a model choice. A setting the served version declares
 * secret is sealed before it is stored, and the answer says `secret: true`; no read answers its value.
 * `secret: false` says the caller took the key for a plain setting (a command line whose value the shell
 * keeps in its history): a key declared secret is then refused, and nothing is stored. `DELETE` on the
 * same path stops delivering it.
 */
export const setEnvironmentSettingBody = z.object({
  value: z.string().max(ENVIRONMENT_SETTING_VALUE_MAX),
  secret: z.literal(false).optional(),
});
export type SetEnvironmentSettingBody = z.infer<typeof setEnvironmentSettingBody>;

/** The most target apps one environment is paired with an environment of another name for. */
export const PEER_PAIRS_PER_ENVIRONMENT_MAX = 16;

/**
 * `PUT /verticals/:slug/environments/:name/peer-pairs/:target`: the environment's calls to `target`
 * reach `target`'s environment `environment` (D-83, #3530), whatever its name. Never production: a name
 * that is not an environment's is refused, and nothing but production calls production. `DELETE` on the
 * same path pairs it by name again.
 */
export const setEnvironmentPeerPairBody = z.object({ environment: environmentName });
export type SetEnvironmentPeerPairBody = z.infer<typeof setEnvironmentPeerPairBody>;

/**
 * One environment as the control plane's API answers it (`GET /verticals/:slug/environments`):
 * the directory's record, with what its scope serves read beside it. `versionId`, `hostname` and
 * `url` are a named environment's preview's; production's are null, since an install's version and
 * hostname are read per install where they are today.
 */
export const appEnvironmentView = appEnvironment.extend({
  versionId: z.string().nullable(),
  hostname: z.string().nullable(),
  url: z.string().nullable(),
});
export type AppEnvironmentView = z.infer<typeof appEnvironmentView>;

/** `POST /verticals/:slug/environments`: name the app's tagged, pinned preview `name` an environment. */
export const defineEnvironmentBody = z.object({ name: environmentName });
export type DefineEnvironmentBody = z.infer<typeof defineEnvironmentBody>;

/**
 * What a serve into a named environment may acknowledge (#3638, D-83): the promote's two checkpoints,
 * judged against the version the environment serves, and the review they were read in (#2333), whose
 * base is that version. It is given per serve and recorded on that environment's serve, so it never
 * reaches another environment or production, and a promote's never reaches an environment. Strict,
 * so `exportBreak`, which is about edges an environment does not have, is refused rather than ignored.
 */
export const environmentServeAcknowledgement = promotionAcknowledgement
  .pick({ permissionChange: true, migrationChange: true, review: true })
  .strict();
export type EnvironmentServeAcknowledgement = z.infer<typeof environmentServeAcknowledgement>;

/**
 * #3638: the `reason` on a serve refused by an environment's checkpoint (`conflict`). The problem
 * document carries `environment`, `base` (the version it serves, which the review is read against)
 * and `checkpoints` (`permissions`, `migrations`), so a client can read the review and answer it.
 */
export const ENVIRONMENT_CHECKPOINT_REASON = 'environment_checkpoint' as const;

/**
 * `POST /verticals/:slug/environments/:name/serve` (#3530 step 4): serve `versionId` on the
 * environment's own script, in place. The first serve creates the script and moves the preview's
 * data onto it once; every later one moves only the version.
 */
export const serveEnvironmentBody = z.object({
  versionId: z.string().min(1),
  /** #3638: the checkpoints this serve acknowledges, in this environment and nowhere else. */
  acknowledge: environmentServeAcknowledgement.optional(),
});
export type ServeEnvironmentBody = z.infer<typeof serveEnvironmentBody>;

/**
 * `PUT /verticals/:slug/environments/:name/effects` (#3530 step 6): give the environment connections
 * of its own, or take that back. Taking it back leaves its connections where they are, unusable,
 * until it is given them again or they are disconnected.
 */
export const setEnvironmentEffectsBody = z.object({ effects: environmentEffects });
export type SetEnvironmentEffectsBody = z.infer<typeof setEnvironmentEffectsBody>;
