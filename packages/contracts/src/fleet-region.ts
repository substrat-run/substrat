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

export const fleetAppPlacement = z.object({ regionId: label, tenantId, scopeId, vertical: verticalSlug }).strict();
export type FleetAppPlacement = z.infer<typeof fleetAppPlacement>;

export interface FleetRegistry {
  regions: (FleetRegionRegistration & { status: string; bucketKeyRef: string; platformSecretRef: string })[];
  placements: Omit<FleetAppPlacement, 'scopeId'>[];
}
