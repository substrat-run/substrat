import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';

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
 * Not here yet (D-83's later steps): edges between two apps' environments, and connections of its
 * own. An environment other than production is inert, as every preview is, whatever it serves from.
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
});
export type AppEnvironment = z.infer<typeof appEnvironment>;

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
 * `POST /verticals/:slug/environments/:name/serve` (#3530 step 4): serve `versionId` on the
 * environment's own script, in place. The first serve creates the script and moves the preview's
 * data onto it once; every later one moves only the version.
 */
export const serveEnvironmentBody = z.object({ versionId: z.string().min(1) });
export type ServeEnvironmentBody = z.infer<typeof serveEnvironmentBody>;
