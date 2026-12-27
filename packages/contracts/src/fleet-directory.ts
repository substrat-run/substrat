import { z } from 'zod';
import { SubstratError } from './errors.js';
import { hostname, routeTarget } from './routing.js';

export const FLEET_DIRECTORY_PATH = '/internal/region-directory';
export const FLEET_DIRECTORY_MAX_BYTES = 1024 * 1024;
// Allow temporary publication outages. Never serve a withdrawn installation forever.
export const FLEET_DIRECTORY_TTL_MS = 45 * 60_000;

// Carry the resolved dispatch policy with the immutable release it describes. A complete
// replacement withdraws a hostname and its installation together, including the last one.
export const fleetDirectory = z.object({
  regionId: z.string().min(1),
  startedAt: z.number().int().positive(),
  entries: z.array(z.object({
    hostname,
    target: routeTarget,
    release: z.string().min(1),
  })),
});
export type FleetDirectory = z.infer<typeof fleetDirectory>;

/** Separate this control message from all other uses of the region's platform secret. */
export const fleetDirectoryKey = (regionId: string, secret: string) =>
  controlKey('substrat/region-directory/v1', regionId, secret);

export const FLEET_HEALTH_PATH = '/internal/region-health';
export const fleetHealthKey = (regionId: string, secret: string) =>
  controlKey('substrat/region-health/v1', regionId, secret);
export const fleetDirectoryHealth = z.enum(['ready', 'missing', 'expired', 'incomplete', 'egress-closed']);
/**
 * What a region's build can do, as the region itself answers a probe: `runs` is the intersection over every node of the region (a node
 * that has not said what it runs counts as running nothing), `version` the answering node's build, and `held` the nodes (three at most)
 * that run less than another node does, so a region held back by one old node names it. `runs` (the intersection over the nodes that registered) is for
 * display: the control plane judges a name by `runsBy` against the nodes it expects, because a node that has not registered is in none of them. A reply with no build is an old region: it runs nothing.
 */
export const fleetRegionBuild = z.object({
  version: z.string().max(64),
  runs: z.array(z.string().max(32)).max(16),
  nodes: z.number().int().min(0).max(64),
  /**
   * For each name, the nodes that said they run it. The control plane keeps a name only if EVERY node it expects for the region is among them, so a
   * node that has not said anything (an old build, or one with no request yet) takes the name away; a node it does not expect is ignored.
   */
  runsBy: z.record(z.string().max(32), z.array(z.string().max(64)).max(32)).refine((by) => Object.keys(by).length <= 16),
  /** The nodes that have said what they run. The control plane compares them with the nodes it expects, and a region whose set differs runs nothing. */
  registered: z.array(z.string().max(64)).max(64),
  held: z.array(z.object({ node: z.string().max(64), version: z.string().max(64), runs: z.array(z.string().max(32)).max(16) })).max(3),
});
export type FleetRegionBuild = z.infer<typeof fleetRegionBuild>;
export type FleetRegionHealth = z.infer<typeof fleetDirectoryHealth> | 'unconfigured' | 'unreachable';

export const FLEET_CONFIGURE_PATH = '/internal/configure';
export const FLEET_CONFIGURE_MAX_BYTES = 1024 * 1024;
export const fleetConfigureKey = (regionId: string, secret: string) =>
  controlKey('substrat/region-configure/v1', regionId, secret);

export const fleetConfigure = z.object({
  tenantId: z.string().min(1),
  scopeId: z.string().min(1),
  vertical: z.string().min(1),
  deliveryId: z.string().uuid(),
  sentAt: z.number().int().positive(),
  entries: z.array(z.object({ key: z.string().min(1), value: z.string() })).min(1),
});

/** Both hops use fixed messages. A facet's error body can contain submitted secrets. */
export function fleetConfigureRefusal(status?: number) {
  switch (status) {
    case 400:
    case 422:
      return { status, message: 'The application rejected invalid configuration.' };
    case 409:
      return { status, message: 'Configuration conflicts with the current settings.' };
    case 413:
      return { status, message: 'Regional configuration too large.' };
    case 501:
      return { status, message: 'This application does not support live configuration.' };
    default:
      return { status: 503, message: 'Regional configuration unavailable.' };
  }
}

async function controlKey(purpose: string, regionId: string, secret: string): Promise<Uint8Array> {
  if (secret.length < 32) throw new Error('Region platform secret is too short');
  const bytes = new TextEncoder().encode(JSON.stringify([purpose, regionId, secret]));
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/**
 * What a region's app is not given (#4648). A region runs the app on workerd without the platform
 * services Cloudflare binds beside a script, and says which in one plain value on the facet's env,
 * so an app, a host or an adapter that meets the absence can say "this region does not offer it"
 * instead of failing on an undefined binding. It is the one name, never a stand-in for a binding
 * itself: an app that asks "is the binding there?" and degrades must keep finding it absent, and a
 * script on Cloudflare never has this value.
 *
 * Two lists, kept apart. {@link REGION_CAPABILITIES} is the fixed vocabulary callers ask with, and
 * only ever grows. {@link REGION_UNAVAILABLE} is what a region lacks today, a subset of it: it
 * shrinks as an adapter lands for a capability, and no caller changes when it does.
 *
 * `ai` is `env.AI` and a model reached over HTTP, `files` the per-tenant attachment bucket, `mail`
 * `env.EMAIL` and the platform's mail relay, and `telemetry` the Analytics Engine datasets
 * (`SUBSTRAT_SCOPE_WORK`, `SUBSTRAT_BROKER_TELEMETRY`).
 */
export const REGION_UNAVAILABLE_BINDING = 'SUBSTRAT_REGION_UNAVAILABLE';
export const REGION_CAPABILITIES = ['ai', 'files', 'mail', 'telemetry'] as const;
export type RegionCapability = (typeof REGION_CAPABILITIES)[number];
/** @deprecated The name this type had when it was the lacking list's element; use `RegionCapability`. */
export type RegionUnavailable = RegionCapability;
export const REGION_UNAVAILABLE: readonly RegionCapability[] = ['ai', 'files', 'mail', 'telemetry'];

/** The value a region sets on a facet's env: the capabilities it does not offer, comma separated. */
export const regionUnavailableValue = (): string => REGION_UNAVAILABLE.join(',');

/**
 * Whether this env says its region does not offer `what`. Whole names only (`mail` never says `ai`).
 * False for an env without the value, which is every script on Cloudflare, and for a name it does not know.
 */
export function regionLacks(env: unknown, what: RegionCapability): boolean {
  const value = (env as Record<string, unknown> | null | undefined)?.[REGION_UNAVAILABLE_BINDING];
  return typeof value === 'string' && value.split(',').some((name) => name.trim() === what);
}

/** What each capability is called in the sentence a refused call answers with. */
const REGION_REFUSAL_NOUN: Record<RegionCapability, string> = {
  ai: 'an AI model',
  files: 'file storage',
  mail: 'outgoing mail',
  telemetry: 'usage figures',
};

/** The stable `reason` a refusal carries, one per capability. */
export const regionRefusalReason = (what: RegionCapability): string => `region_does_not_offer_${what}`;

/**
 * The refusal a call answers with where a region does not offer what it asks for, in place of a
 * `TypeError` on an undefined binding or a fetch with nowhere to go: the `unavailable` problem,
 * its `reason` stable and per capability.
 */
export function regionRefusal(what: RegionCapability): SubstratError {
  return new SubstratError('unavailable', `This region does not offer ${REGION_REFUSAL_NOUN[what]}.`, { reason: regionRefusalReason(what) });
}

/** Throws {@link regionRefusal} when `env` says its region lacks `what`; returns otherwise. The one call a refusing place makes. */
export function regionGuard(env: unknown, what: RegionCapability): void {
  if (regionLacks(env, what)) throw regionRefusal(what);
}
