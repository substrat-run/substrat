import { z } from 'zod';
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
export const fleetDirectoryHealth = z.enum(['ready', 'missing', 'expired']);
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
