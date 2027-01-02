import { z } from 'zod';
import { connectionLandingsOfManifestJson, exportsOfManifestJson, importsOfManifestJson } from './deploy.js';
import { fleetRegionBuild } from './fleet-directory.js';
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

/** `POST /api/regions/:id/pause`: the live scopes placed in the region, named back by the staff member pausing it. */
export const fleetRegionPause = z.object({ acknowledgeScopes: z.number().int().nonnegative().optional() }).strict();

/** One pause or resume of a region, for `HostAdmin.recordRegionPause`: `pauseRegion` or `resumeRegion` in the admin log. */
export const fleetRegionPauseAudit = z.discriminatedUnion('paused', [
  z.object({ regionId: label, paused: z.literal(true), placedScopes: z.number().int().nonnegative() }).strict(),
  z.object({ regionId: label, paused: z.literal(false) }).strict(),
]);
export type FleetRegionPauseAudit = z.infer<typeof fleetRegionPauseAudit>;

export interface FleetRegistry {
  /** On the answer to a resume: what it has not done yet. */
  notice?: string;
  regions: (FleetRegionRegistration & {
    status: string; bucketKeyRef: string; platformSecretRef: string; encrypted?: boolean;
    /** A null deployment is unreadable. A null prefix within a readable deployment means the bucket root. */
    deployment?: { fleetPrefix: string | null; publicKey: string } | null;
    /**
     * What the region last said about its build (`build`: what it runs, and which nodes hold it back; null when it never said, which is
     * an old region), when (`answeredAt`), and when it last accepted a directory. `nodeDifference` is how the nodes that registered differ from the nodes the control plane expects: an expected node that is missing takes every name away, and one that is not expected is ignored. Null before the control plane first heard from it.
     */
    report?: { build: z.infer<typeof fleetRegionBuild> | null; answeredAt: string | null; acceptedPassAt: string | null; nodeDifference?: { missing: string[]; unexpected: string[] } } | null;
  })[];
  /**
   * `held`, one entry per scope of the app whose current release uses something regions do not support yet. `reasons` are
   * sentences for staff and `since` is when this release was first held. With `serving` false the release is not going out and the
   * one already in the region keeps serving; with `serving` true the region already served this release when the check began, and it
   * keeps serving, but the next release that uses it will not go out either.
   */
  placements: (Omit<FleetAppPlacement, 'scopeId'> & { held?: { scopeId: string; release: string; reasons: string[]; since: string; serving: boolean }[] })[];
}

/**
 * The two smallest policies a region's bucket users carry, as S3 policy documents: the one source a provisioning
 * run and the local proof both read. `node` reads, writes, lists and deletes everything under `<prefix>/v1/`
 * except `deploy/` (and the bare key `<prefix>/v1/deploy`), which it only reads and lists (what a deploy publishes is code every node runs, so a node
 * that can write it can plant code for the rest). `deploy` touches `<prefix>/v1/deploy/` and nothing else, so
 * it cannot read an app's data. `inspect` lists the bucket's key names, its unfinished uploads and its versioning
 * state and touches no object: only the short-lived user a region's removal makes, to see the bucket is empty
 * before it removes it, carries it.
 */
export function fleetBucketPolicies(bucket: string, prefix: string) {
  const v1 = `${prefix}/v1`;
  const doc = (statements: readonly object[]) => ({ Version: '2012-10-17', Statement: statements });
  const list = (under: string) => ({ Effect: 'Allow', Action: ['s3:ListBucket'], Resource: [`arn:aws:s3:::${bucket}`], Condition: { StringLike: { 's3:prefix': [under] } } });
  return {
    node: doc([
      { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: [`arn:aws:s3:::${bucket}/${v1}/*`] },
      list(`${v1}/*`),
      { Effect: 'Deny', Action: ['s3:PutObject', 's3:DeleteObject'], Resource: [`arn:aws:s3:::${bucket}/${v1}/deploy`, `arn:aws:s3:::${bucket}/${v1}/deploy/*`] },
    ]),
    deploy: doc([
      { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: [`arn:aws:s3:::${bucket}/${v1}/deploy/*`] },
      list(`${v1}/deploy/*`),
    ]),
    inspect: doc([
      { Effect: 'Allow', Action: ['s3:ListBucket', 's3:ListBucketMultipartUploads', 's3:GetBucketVersioning'], Resource: [`arn:aws:s3:::${bucket}`] },
    ]),
  };
}

/**
 * What a region does not support yet, read from a stored manifest. An app that declares any of it would run half in a region
 * (its work due later, its events and its connections, have no path there yet), so a release that declares it is neither placed
 * nor published. Empty is the only pass: a manifest that is missing, is not JSON or has a field that does not parse is a
 * refusal with its own sentence, never "declares nothing".
 *
 * `schedules` and `requires` are written only when there is something to write, so absent means "none" from a push that
 * recorded them and "unknown" from an older one. The sign that tells them apart is `declaredEvents`, which a push has always
 * written since the platform began recording schedules (an empty list when there are none): a manifest with neither is too old
 * to judge, and is refused with "push it again".
 *
 * `runs` is what the region's build says it runs (`fleetRegionBuild`): a feature the region runs is not refused for it. A region that
 * has said nothing runs nothing, which is the default.
 */
export function regionUnsupportedOf(manifestJson: string | null | undefined, runs: readonly string[] = []): string[] {
  const unreadable = ['the release’s manifest cannot be read'];
  if (!manifestJson) return unreadable;
  let manifest: unknown;
  try { manifest = JSON.parse(manifestJson); } catch { return unreadable; }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return unreadable;
  const m = manifest as { schedules?: unknown; requires?: unknown; declaredEvents?: unknown };
  const reasons: string[] = [];
  if (m.schedules === undefined && m.declaredEvents === undefined) {
    reasons.push('the release was pushed before the platform recorded its schedules: push it again');
  } else if (m.schedules !== undefined) {
    if (!Array.isArray(m.schedules)) reasons.push('its declared schedules cannot be read');
    else if (m.schedules.length > 0 && !runs.includes('schedules')) reasons.push('it declares schedules (including a purge of binned rows)');
  }
  if (m.requires !== undefined) {
    if (!Array.isArray(m.requires)) reasons.push('its required capabilities cannot be read');
    else if (m.requires.length > 0) reasons.push('it requires a capability the platform wires (a connector or an issuer)');
  }
  const consumes = importsOfManifestJson(manifestJson);
  if (consumes.kind !== 'none') reasons.push(consumes.kind === 'imports' ? 'it consumes events from other apps' : 'its event imports cannot be read');
  const sends = exportsOfManifestJson(manifestJson);
  if (sends.kind !== 'none') reasons.push(sends.kind === 'exports' ? 'it sends events to other apps' : 'its event exports cannot be read');
  const connections = connectionLandingsOfManifestJson(manifestJson);
  if (connections.kind !== 'none') reasons.push(connections.kind === 'landings' ? 'it lands connections' : 'its connection landings cannot be read');
  return reasons;
}

/** The sentence a staff member reads: a feature not supported in regions yet, and which. */
export const regionUnsupportedSentence = (reasons: string[]) => `Not supported in regions yet: ${reasons.join('; ')}.`;
