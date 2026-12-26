import { z } from 'zod';
import { scopeId, tenantId, verticalSlug } from './ids.js';

// Deployment regions are independent of hostnameRegion (Cloudflare TLS geography).
const label = z.string().regex(/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const domain = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);

// Only an HTTPS origin. Never accept userinfo, paths or signed query strings.
export const fleetRegionRegistration = z.object({
  id: label,
  provider: label,
  zone: label,
  bucket: z.string().min(3).max(63).regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/),
  bucketRegion: label,
  endpoint: z.string().refine(value => value.startsWith('https://') && domain.safeParse(value.slice(8)).success),
  baseDomain: domain,
  nodes: z.array(label).max(32).refine(nodes => new Set(nodes).size === nodes.length),
}).strict();
export type FleetRegionRegistration = z.infer<typeof fleetRegionRegistration>;

// Only the write request can contain credentials. Reads use FleetRegistry.
export const fleetRegionCredentials = z.object({
  keyId: z.string().min(1).max(256).regex(/^\S+$/),
  secret: z.string().min(1).max(1024).regex(/^\S+$/),
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
  fleetPrefix: z.string().max(255).regex(/^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/).optional(),
  platformSecret: z.string().min(32).max(1024).regex(/^\S+$/),
}).strict();
export const fleetRegionSubmission = fleetRegionRegistration.extend({ credentials: fleetRegionCredentials.optional() });
export type FleetRegionSubmission = z.infer<typeof fleetRegionSubmission>;

export const fleetAppPlacement = z.object({ regionId: label, tenantId, scopeId, vertical: verticalSlug }).strict();
export type FleetAppPlacement = z.infer<typeof fleetAppPlacement>;

export interface FleetRegistry {
  regions: (FleetRegionRegistration & {
    status: string; bucketKeyRef: string; platformSecretRef: string; encrypted?: boolean;
    /** A null deployment is unreadable. A null prefix within a readable deployment means the bucket root. */
    deployment?: { fleetPrefix: string | null; publicKey: string } | null;
  })[];
  /**
   * `held`: a newer release of the app uses something regions do not support yet, so it is not sent, and the release the region
   * already serves stays. `reasons` are sentences for staff; `since` is when this release was first held.
   */
  placements: (Omit<FleetAppPlacement, 'scopeId'> & { held?: { release: string; reasons: string[]; since: string } })[];
}
