/**
 * What the platform's own host reads of one app (25d A, scope-facets.md §9, broker RFC §6.4).
 *
 * An app whose every scope and whose routes run in their facets holds nothing in its script but data:
 * its modules as declarations, its operations, its door module's options and its world, plus the few
 * facts of its entry declaration (who owns the seat, the join operation, sign-up). `renderEntry` writes
 * that data into a generated entry the app's own bundle carries. The platform host
 * (`@substrat-run/platform-host`) is the same entry as one module the platform builds, reading this
 * value at run time instead, so the script's isolate can run the platform's code alone.
 *
 * Each value inside is read back by the function that made it (`declaredApp`, `readOperationSurface`,
 * `readDoorDeclaration`, `readWorldDeclaration`), so this schema holds the envelope and the flags and
 * leaves those four opaque. Strict: a key this version does not know is refused, never ignored.
 */
import { z } from 'zod';
import { eventType } from './events.js';
import { verticalConnectorProvider } from './vertical-connector.js';

/** The version of {@link platformHostData}: a host refuses data of another. */
export const PLATFORM_HOST_DATA_VERSION = 1;

const SLUG = /^[a-z][a-z0-9-]*$/;
const OPERATION = /^[a-z][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)+$/;
const SETTING = /^[A-Z][A-Z0-9_]*$/;

const operation = z.string().regex(OPERATION, 'an operation name (<namespace>/<name>)');

/** Open sign-up, as the entry declaration states it (`substrat.entry.signUp`, #3378, #4578). */
export const platformHostSignUp = z
  .object({
    role: z.string().min(1),
    record: operation.optional(),
    admits: operation.optional(),
    setting: z.string().regex(SETTING, 'a setting key').optional(),
    rateSetting: z.string().regex(SETTING, 'a setting key').optional(),
  })
  .strict();

/**
 * The door options the host takes from the app's door declaration: the door's own, and nothing else.
 * Everything else a door is given — who may sign up and as what, the service accounts and their roles,
 * the people, offers and delegations, the store-call principal, the world build, the entitlements the
 * app declares — the host writes itself from the reviewed declarations, or never takes from an app at
 * all. An allowlist, so a door option added later is refused until it is named here.
 */
export const PLATFORM_HOST_DOOR_OPTIONS: readonly string[] = [
  'invites',
  'inviteLinks',
  'members',
  'me',
  'unbound',
  'sites',
  'ownerClaim',
  'admitByAddress',
  'unbind',
  'worldBuildRunningMs',
  'worldBuildCloseDelaysMs',
];

/**
 * One of the app's own connectors as the host holds it: the provider and the events routed to it, which is
 * all the script needs. Its code is in the routes facet's text and runs in an isolate of its own.
 */
export const platformHostConnector = z
  .object({ provider: verticalConnectorProvider, events: z.array(eventType).max(8) })
  .strict();
export type PlatformHostConnector = z.infer<typeof platformHostConnector>;

/** The data the platform host serves one app version from. */
export const platformHostData = z
  .object({
    v: z.literal(PLATFORM_HOST_DATA_VERSION),
    /** The app's slug: the last part of each facet's isolate id. */
    app: z.string().regex(SLUG, 'an app slug'),
    /** The role the owner seat takes. */
    ownerRole: z.string().min(1),
    /** The kernel's `appDeclarationsOf`, read back with `declaredApp`. */
    declarations: z.unknown(),
    /** vertical-host's `operationSurfaceOf`, read back with `readOperationSurface`. */
    operations: z.unknown(),
    /** vertical-host's `doorDeclarationOf`, read back with `readDoorDeclaration`. Absent: no door module. */
    door: z.unknown().optional(),
    /** vertical-host's `worldDeclarationOf`, read back with `readWorldDeclaration`. Absent: no world. */
    world: z.unknown().optional(),
    /** The operation a person's first arrival runs with `{ displayName }`. */
    join: operation.optional(),
    signUp: platformHostSignUp.optional(),
    /** The key the service accounts are recorded under; their roles are the declarations' `serviceRoles`. */
    services: z.string().min(1).optional(),
    /** The door serves and removes files at `/api/attachments/:attachmentId`. */
    attachments: z.literal(true).optional(),
    /** The door is handed the `delegations` the modules declare (D-96). */
    delegations: z.literal(true).optional(),
    /** The door is handed the `delegations` the modules declare on the `mcp` channel, for the MCP endpoint (#4532). */
    mcpDelegations: z.literal(true).optional(),
    /** The door is handed the `offers` the modules declare (D-89). */
    offers: z.literal(true).optional(),
    /** Each session keeps its refresh token (#3161). */
    refreshTokens: z.literal(true).optional(),
    /** A route's store call follows the platform's switch (K-67). */
    storeCalls: z.literal(true).optional(),
    /** The providers the app defines itself (#3525). Absent: it mounts none, and a connector call answers 501. */
    connectors: z
      .array(platformHostConnector)
      .min(1)
      .refine((cs) => new Set(cs.map((c) => c.provider)).size === cs.length, { message: 'a provider is named once' })
      .optional(),
    /** The delivery broker is served through the supervisor too (#3466). */
    broker: z.literal(true).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.signUp !== undefined && d.signUp.role === d.ownerRole) {
      ctx.addIssue({ code: 'custom', path: ['signUp', 'role'], message: "a newcomer never takes the owner seat's role" });
    }
    // `readDoorDeclaration` judges the envelope; this judges which options it may carry.
    const door = (d.door as { door?: unknown } | null | undefined)?.door;
    if (door !== null && typeof door === 'object' && !Array.isArray(door)) {
      for (const key of Object.keys(door)) {
        if (!PLATFORM_HOST_DOOR_OPTIONS.includes(key)) {
          ctx.addIssue({ code: 'custom', path: ['door', 'door', key], message: `the platform host does not take '${key}' from a door declaration` });
        }
      }
    }
    if (d.declarations === undefined) ctx.addIssue({ code: 'custom', path: ['declarations'], message: 'required' });
    if (d.operations === undefined) ctx.addIssue({ code: 'custom', path: ['operations'], message: 'required' });
  });

export type PlatformHostData = z.infer<typeof platformHostData>;
